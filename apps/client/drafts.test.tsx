import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, Job, JobList, MemberContext } from "../../packages/protocol/src/api";
import type { ChatUpload } from "../../packages/protocol/src/chat-upload-limits";

// Headless only: the platforms' test hosts have no size of their own to change.
const SERVER = "https://waka.test";
const ORG = `${SERVER}/api/orgs/org`;
const COMPUTER = { platform: "macos", width: 1280, height: 800 } as const;
const WRITTEN = `written:${SERVER}`;

type Post = { id: string; text: string; files: string[]; job: unknown };
const row = (id: string, title: string, at = "2026-12-20T08:00:00Z"): Job => ({ id, title, service: null, state: "idle", at, from: null, task: null, cancels: 0, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null });

/** A server with conversations that are made by their first message, as the real one makes them. `down` refuses every message, after `slow` milliseconds. */
async function start(options: { platform?: "macos" | "ios"; width?: number; height?: number } = COMPUTER) {
  const server = { down: false, lost: false, slow: 0, posts: [] as Post[], unknown: [] as string[], talks: new Map<string, ChatHistory["messages"]>([["chat", []], ["stock", []], ["plan", []]]), titles: new Map([["stock", "Stock check"], ["plan", "Weekly plan"]]) };
  const say = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text" as const, text }] });
  server.talks.get("chat")!.push(say("hello", "assistant", "Hi, I'm Setall."));
  server.talks.get("stock")!.push(say("stock-1", "assistant", "12 blankets are left."));
  server.talks.get("plan")!.push(say("plan-1", "assistant", "The plan is ready."));
  /** Starts the app with what this device kept of the time before, which it can read after `slow`. */
  const begin = async (storage: Record<string, string>, slow?: Promise<void>) => {
    const app = await open("./App.tsx", {
      ...options, storage, localeSettings: { languages: ["en"] },
      ...(slow && { modules: { nsh: { "Storage.getItem": async (key: string) => { if (key === WRITTEN) await slow; return storage[key] ?? null; } } } }),
      network: {
        [`GET ${SERVER}/api/me/context?user&goals&activity`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "admin" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
        [`GET ${ORG}/jobs`]: () => ({ body: { mine: [...server.titles].map(([id, title]) => row(id, title)).reverse(), team: [] } satisfies JobList }),
        [`GET ${SERVER}/eve/v1/web*`]: ({ url }) => {
          const id = new URL(url).searchParams.get("conversation") ?? "chat";
          const messages = server.talks.get(id);
          if (!messages) server.unknown.push(url);
          return messages ? { body: { messages, pending: [], handled: messages.map((message) => message.id) } satisfies ChatHistory } : { status: 404 };
        },
        [`POST ${SERVER}/eve/v1/web`]: ({ body }) => {
          const { id, messages: [message] } = JSON.parse(body!) as { id: string; messages: [{ id: string; parts: { text?: string; filename?: string }[]; metadata?: { job?: object } }] };
          const text = message.parts.map((part) => part.text ?? "").join("");
          server.posts.push({ id, text, files: message.parts.flatMap((part) => part.filename ?? []), job: message.metadata?.job });
          if (server.down) return { status: 503, delay: server.slow };
          // The app never hears of it, as when it is closed before the server has answered.
          if (server.lost) return { status: 200, delay: 60_000 };
          if (!server.talks.has(id) && !message.metadata?.job) return { status: 404 };
          if (!server.talks.has(id)) { server.talks.set(id, []); server.titles.set(id, text.split("\n")[0]!); }
          server.talks.get(id)!.push(say(message.id, "user", text), say(`reply:${message.id}:s:t`, "assistant", `About ${text}`));
          return { headers: { "content-type": "text/event-stream" }, body: `data: ${JSON.stringify({ type: "text-delta", id: "r", delta: `About ${text}` })}\n\n` };
        },
        [`POST ${ORG}/uploads*`]: ({ url }) => {
          const filename = new URL(url).searchParams.get("name")!;
          return { body: { url: `/api/orgs/org/uploads/${"b".repeat(24)}/${filename}`, filename, mediaType: "text/csv", size: 3 } satisfies ChatUpload };
        },
      },
    });
    await app.waitFor("id:job-stock");
    return app;
  };
  return { app: await begin({ server: SERVER, token: "session.signature", "welcomed:org": "1" }), server, begin, say };
}
const rows = (app: App) => ["stock", "plan"].reduce((sum, id) => sum + app.count(`id:job-${id}`), 0);

test("opens a new chat that no list has before its first message, which then makes it", async () => {
  const { app, server } = await start();
  await app.keyboard.press("mod+n");
  await app.waitFor("id:job");
  await app.waitFor("id:composer");
  // Nobody has made it yet, so there is nothing to read and nothing to list.
  await app.wait(300);
  expect([server.unknown, server.posts, rows(app)]).toEqual([[], [], 2]);
  await app.type("id:composer", "Compare prices");
  await app.keyboard.press("enter");
  await app.waitFor("text:About Compare prices");
  const [{ id, job }] = server.posts as [Post];
  expect(id).toMatch(/^[a-z0-9]{24}$/);
  expect(job).toEqual({});
  await app.waitFor(`id:job-${id} >> text:Compare prices`);
  // What follows belongs to the conversation that exists.
  await app.type("id:composer", "And shipping");
  await app.keyboard.press("enter");
  await app.waitFor("text:About And shipping");
  expect(server.posts.map((post) => [post.id === id, post.job])).toEqual([[true, {}], [true, undefined]]);
});

test("comes back to the same new chat until its first message is sent, and opens another one after that", async () => {
  const { app, server } = await start();
  await app.keyboard.press("mod+n");
  await app.type("id:composer", "Compare");
  await app.press("id:job-stock");
  await app.waitFor("text:12 blankets are left.");
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => app.value("id:composer") === "Compare");
  await app.keyboard.press("enter");
  await app.waitFor("text:About Compare");
  await app.keyboard.press("mod+n");
  await app.waitFor("text:About Compare", { state: "gone" });
  expect(app.value("id:composer")).toBe("");
  await app.type("id:composer", "Invoices");
  await app.keyboard.press("enter");
  await app.waitFor("text:About Invoices");
  expect(app.count("text:About Compare")).toBe(0);
  expect(new Set(server.posts.map(({ id }) => id)).size).toBe(2);
});

test("keeps the first message of a new chat when the server did not take it, and makes the chat with the next try", async () => {
  const { app, server } = await start();
  server.down = true;
  await app.keyboard.press("mod+n");
  await app.type("id:composer", "Compare prices");
  await app.keyboard.press("enter");
  await app.waitFor("id:unsent", { timeout: 10_000 });
  expect([rows(app), app.value("id:composer"), app.count("id:ideas")]).toEqual([2, "", 0]);
  await app.press("id:job-stock");
  await app.waitFor("text:12 blankets are left.");
  await app.keyboard.press("mod+n");
  await app.press("role:button[Edit Compare prices]");
  await app.waitUntil(() => app.value("id:composer") === "Compare prices");
  expect(app.count("id:unsent")).toBe(0);
  server.down = false;
  await app.keyboard.press("enter");
  await app.waitFor("text:About Compare prices");
  expect(server.posts.map(({ id, job }) => [id === server.posts[0]!.id, job])).toEqual([[true, {}], [true, {}]]);
});

test("keeps what the member writes in each conversation apart, also when the window becomes narrow and wide", async () => {
  const { app } = await start();
  app.onPick(() => [{ name: "order.csv", data: Buffer.from("1,2") }]);
  await app.press("id:job-stock");
  await app.type("id:composer", "Order 20 more");
  await app.press("role:button[Add photos or files]");
  await app.waitFor("text:CSV");
  await app.press("id:job-plan");
  await app.waitFor("text:The plan is ready.");
  expect([app.value("id:composer"), app.count("id:upload")]).toEqual(["", 0]);
  await app.type("id:composer", "Move it to Friday");
  for (const width of [700, 1280]) {
    await app.setViewport(width, 800);
    await app.waitUntil(() => app.value("id:composer") === "Move it to Friday");
  }
  await app.press("id:job-stock");
  await app.waitFor("text:12 blankets are left.");
  expect([app.value("id:composer"), app.count("id:upload")]).toEqual(["Order 20 more", 1]);
  await app.keyboard.press("enter");
  await app.waitFor("text:About Order 20 more");
  await app.press("id:job-plan");
  await app.press("id:job-stock");
  await app.waitFor("text:About Order 20 more");
  // What was sent is no draft any more.
  expect([app.value("id:composer"), app.count("id:upload")]).toEqual(["", 0]);
});

/** What this device keeps of what the member wrote. */
const kept = (app: App) => app.storage()[WRITTEN] ?? "";

test("still has what did not go out, its files and every draft after the app was closed", async () => {
  const { app, server, begin } = await start();
  app.onPick(() => [{ name: "order.csv", data: Buffer.from("1,2") }]);
  server.down = true;
  await app.keyboard.press("mod+n");
  await app.press("role:button[Add photos or files]");
  await app.waitFor("text:CSV");
  await app.type("id:composer", "Compare prices");
  await app.keyboard.press("enter");
  await app.waitFor("id:unsent", { timeout: 10_000 });
  await app.press("id:job-stock");
  await app.waitFor("text:12 blankets are left.");
  await app.type("id:composer", "Order 20 more");
  await app.press("id:ask");
  await app.type("id:composer", "Good morning");
  await app.waitUntil(() => ["Compare prices", "order.csv", "Order 20 more", "Good morning"].every((words) => kept(app).includes(words)));

  const later = await begin(app.storage());
  await later.waitUntil(() => later.value("id:composer") === "Good morning");
  await later.press("id:job-stock");
  await later.waitFor("text:12 blankets are left.");
  expect(later.value("id:composer")).toBe("Order 20 more");
  await later.keyboard.press("mod+n");
  await later.waitFor("id:unsent");
  await later.wait(300);
  // Nothing goes out by itself.
  expect([server.posts.length, later.value("id:composer"), later.count("text:Compare prices")]).toEqual([1, "", 1]);
  server.down = false;
  await later.press("role:button[Try again Compare prices]");
  await later.waitFor("text:About Compare prices");
  expect(server.posts.map(({ id, files, job }) => [id === server.posts[0]!.id, files, job])).toEqual([[true, ["order.csv"], {}], [true, ["order.csv"], {}]]);
  await later.waitUntil(() => !kept(later).includes("Compare prices") && kept(later).includes("Order 20 more"));
  // The next new chat is an empty one.
  await later.keyboard.press("mod+n");
  await later.waitFor("text:About Compare prices", { state: "gone" });
  expect(later.count("id:unsent")).toBe(0);
});

test("gives a conversation back what was written in it when its page is there first, open or left again", async () => {
  const { app, server, begin } = await start();
  server.down = true;
  for (const [id, told, sent, draft] of [["stock", "12 blankets are left.", "Order 20 more", "And 5 pillows"], ["plan", "The plan is ready.", "Move it to Friday", "Or to Monday"]] as const) {
    await app.press(`id:job-${id}`);
    await app.waitFor(`text:${told}`);
    await app.type("id:composer", sent);
    await app.keyboard.press("enter");
    await app.waitFor("id:unsent", { timeout: 10_000 });
    await app.type("id:composer", draft);
  }
  const all = ["Order 20 more", "And 5 pillows", "Move it to Friday", "Or to Monday"];
  await app.waitUntil(() => all.every((words) => kept(app).includes(words)));

  // The device takes a while to read it, and the member is in a conversation by then, as after a press on a notification.
  const storage = app.storage();
  let give = () => {};
  const later = await begin(storage, new Promise<void>((resolve) => { give = resolve; }));
  await later.press("id:job-plan");
  await later.waitFor("text:The plan is ready.");
  await later.press("id:job-stock");
  await later.waitFor("text:12 blankets are left.");
  expect([later.value("id:composer"), later.count("id:unsent")]).toEqual(["", 0]);
  give();
  await later.waitUntil(() => later.value("id:composer") === "And 5 pillows");
  await later.waitFor("id:unsent");
  await later.press("id:job-plan");
  await later.waitUntil(() => later.value("id:composer") === "Or to Monday");
  await later.waitFor("id:unsent");
  await later.type("id:composer", "Or to Monday, at 9");
  await later.waitUntil(() => kept(later).includes("Or to Monday, at 9"));
  expect(all.filter((words) => !kept(later).includes(words))).toEqual([]);
  expect(server.posts.length).toBe(2);
});

test("finds out what became of a message that was on its way when the app was closed", async () => {
  for (const arrived of [true, false]) {
    const { app, server, begin, say } = await start();
    server.lost = true;
    await app.press("id:job-stock");
    await app.type("id:composer", "Order 20 more");
    await app.keyboard.press("enter");
    await app.waitUntil(() => kept(app).includes("Order 20 more") && server.posts.length === 1);
    const storage = app.storage();
    if (arrived) {
      const { id } = JSON.parse(storage[WRITTEN]!).org.stock.unsettled[0] as { id: string };
      server.talks.get("stock")!.push(say(id, "user", "Order 20 more"), say(`reply:${id}:s:t`, "assistant", "20 more are on order."));
    }
    const later = await begin(storage);
    await later.press("id:job-stock");
    await later.waitFor(arrived ? "text:20 more are on order." : "id:unsent", { timeout: 10_000 });
    await later.waitFor("text:12 blankets are left.");
    expect([arrived, later.count("id:own"), later.count("id:unsent"), server.posts.length]).toEqual([arrived, 1, arrived ? 0 : 1, 1]);
    if (arrived) await later.waitUntil(() => !kept(later));
  }
});

test("finds the first message of a new chat again that was on its way when the app was closed", async () => {
  const { app, server, begin } = await start();
  server.lost = true;
  await app.keyboard.press("mod+n");
  await app.type("id:composer", "Compare prices");
  await app.keyboard.press("enter");
  await app.waitUntil(() => kept(app).includes("Compare prices") && server.posts.length === 1);

  const later = await begin(app.storage());
  await later.keyboard.press("mod+n");
  await later.waitFor("text:Compare prices");
  await later.waitFor("id:unsent", { timeout: 10_000 });
  await later.waitFor("text:Not sent");
  expect(server.posts.length).toBe(1);
  server.lost = false;
  await later.press("role:button[Try again Compare prices]");
  await later.waitFor("text:About Compare prices");
  expect(server.posts.map(({ id, job }) => [id === server.posts[0]!.id, job])).toEqual([[true, {}], [true, {}]]);
});

test("finds the first message of a new chat again that was refused after the member had begun another one", async () => {
  const { app, server } = await start();
  Object.assign(server, { down: true, slow: 1_500 });
  await app.keyboard.press("mod+n");
  await app.type("id:composer", "Compare prices");
  await app.keyboard.press("enter");
  await app.waitUntil(() => server.posts.length === 1);
  await app.press("id:job-stock");
  await app.waitFor("text:12 blankets are left.");
  // It may still arrive, so a new chat is another one.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:ideas");
  expect(app.count("text:Compare prices")).toBe(0);
  await app.wait(2_000);
  await app.keyboard.press("mod+n");
  await app.waitFor("text:Compare prices");
  await app.waitFor("id:unsent", { timeout: 10_000 });
  expect(server.posts.length).toBe(1);
});

test("offers on a phone what did not begin, where a job begins", async () => {
  const { app, server, begin } = await start({ platform: "ios", width: 390, height: 844 });
  server.lost = true;
  await app.press("role:button[New job]");
  await app.type("id:new-job", "Compare prices\nin euros");
  await app.press("role:button[Give Setall a job]");
  await app.waitUntil(() => kept(app).includes("Compare prices") && server.posts.length === 1);

  const later = await begin(app.storage());
  await later.press("role:button[New job]");
  await later.press("text:Compare prices");
  await later.waitFor("id:unsent", { timeout: 10_000 });
  expect(server.posts.length).toBe(1);
  server.lost = false;
  await later.press("id:unsent >> text:Try again");
  await later.waitFor("text:About Compare prices in euros", { timeout: 10_000 });
  expect(server.posts[1]!.id).toBe(server.posts[0]!.id);
});

test("leaves nothing of what the member wrote on the device when they sign out", async () => {
  const { app } = await start();
  await app.type("id:composer", "For my eyes only");
  await app.waitUntil(() => kept(app).includes("For my eyes only"));
  await app.press("role:button[Your account]");
  await app.press("role:menuitem[Sign out]");
  await app.waitFor("id:composer", { state: "gone" });
  await app.wait(500);
  expect(app.storage()[WRITTEN]).toBe(undefined);
});
