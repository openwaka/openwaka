import { expect, open, test, type App } from "nsh/test";

import type { ChatHistory, Job, JobList, MemberContext } from "../../packages/protocol/src/api";
import type { ChatUpload } from "../../packages/protocol/src/chat-upload-limits";

// Headless only: the platforms' test hosts have no size of their own to change.
const SERVER = "https://waka.test";
const ORG = `${SERVER}/api/orgs/org`;
const COMPUTER = { platform: "macos", width: 1280, height: 800 } as const;

type Post = { id: string; text: string; files: string[]; job: unknown };
const row = (id: string, title: string, at = "2026-12-20T08:00:00Z"): Job => ({ id, title, service: null, state: "idle", at, from: null, task: null, cancels: 0, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null });

/** A server with conversations that are made by their first message, as the real one makes them. `down` refuses every message. */
async function start(options: { platform?: "macos" | "ios"; width?: number; height?: number } = COMPUTER) {
  const server = { down: false, posts: [] as Post[], unknown: [] as string[], talks: new Map<string, ChatHistory["messages"]>([["chat", []], ["stock", []], ["plan", []]]), titles: new Map([["stock", "Stock check"], ["plan", "Weekly plan"]]) };
  const say = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text" as const, text }] });
  server.talks.get("chat")!.push(say("hello", "assistant", "Hi, I'm Waka."));
  server.talks.get("stock")!.push(say("stock-1", "assistant", "12 blankets are left."));
  server.talks.get("plan")!.push(say("plan-1", "assistant", "The plan is ready."));
  const app = await open("./App.tsx", {
    ...options, storage: { server: SERVER, token: "session.signature", "welcomed:org": "1" }, localeSettings: { languages: ["en"] },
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
        if (server.down) return { status: 503 };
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
  return { app, server };
}
const rows = (app: App) => ["stock", "plan"].reduce((sum, id) => sum + app.count(`id:job-${id}`), 0);

test("opens a new chat that no list has before its first message, which then makes it", async () => {
  const { app, server } = await start();
  await app.keyboard.press("mod+n");
  await app.waitFor("id:job");
  await app.waitFor("id:composer");
  // Nobody has made it yet, so there is nothing to read and nothing to list.
  await app.wait(300);
  expect([server.unknown.filter((url) => !url.includes("next-step")), server.posts, rows(app)]).toEqual([[], [], 2]);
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

test("gives the first message of a new chat back when the server did not take it, and makes the chat with the next try", async () => {
  const { app, server } = await start();
  server.down = true;
  await app.keyboard.press("mod+n");
  await app.type("id:composer", "Compare prices");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.value("id:composer") === "Compare prices", { timeout: 10_000 });
  expect(rows(app)).toBe(2);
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
