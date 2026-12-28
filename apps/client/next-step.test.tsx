import { expect, open, test } from "nsh/test";

import type { ChatHistory, Job, JobList, MemberContext, NextStepUse, WaitingRequests } from "../../packages/protocol/src/api";
import type { ChatUpload } from "../../packages/protocol/src/chat-upload-limits";
import { chatSignInMarkdown, promptAnswers } from "../../packages/protocol/src/web-chat";

// Headless only: the platforms' test hosts have no manual clock and take no stand-in for the screen reader.
const SERVER = "http://localhost:3000";
const COMPUTER = { platform: "macos", width: 1280, height: 800 } as const;
const TABLET = { platform: "ios", width: 1180, height: 820 } as const;
const PHONE = { platform: "ios" } as const;
const WORDS = "Which of them is overdue?";
const SHOWN = `text:${WORDS}`;

type Options = Partial<NonNullable<Parameters<typeof open>[1]>>;
type Network = Exclude<NonNullable<Options["network"]>, string>;
type Request = { url: string; body?: string | null };
const say = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text" as const, text }] });
const job = (id: string, title: string): Job => ({ id, title, service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null, task: null, reply: null, news: null, problem: null });

/**
 * Opens a member's chat on a server that keeps each reply at once. A suggestion comes when the test gives one with `suggest`.
 * `talks` are the member's own chat and those about their two jobs.
 */
async function start(device: Options, { reply = "A, B and C are open.", network = {} as Network } = {}) {
  const talks: Record<string, ChatHistory["messages"]> = {
    chat: [say("hello", "assistant", "Hi, I'm Waka.")], stock: [say("stock", "assistant", "Shelf 4 is empty.")], prices: [say("prices", "assistant", "Mia raised two prices.")],
  };
  const server = {
    talks, reply,
    /** It takes no message. */
    refuses: false,
    /** What the member sent, by its ID. */
    sent: new Map<string, string>(),
    asked: [] as Record<string, string>[],
    used: [] as (NextStepUse & { conversation: string })[],
    /** What the screen reader said. */
    heard: [] as string[],
  };
  const waiting: ((suggestion: string | null) => void)[] = [];
  const routes: Network = {
    [`GET ${SERVER}/api/me/context?user`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "member" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
    [`GET ${SERVER}/api/orgs/org/jobs`]: { body: { mine: [job("stock", "Stock check"), job("prices", "Prices")], team: [] } satisfies JobList },
    [`POST ${SERVER}/eve/v1/web/next-step*`]: ({ url }: Request) => {
      server.asked.push(Object.fromEntries(new URL(url).searchParams));
      return new Promise((answer) => waiting.push((suggestion) => answer({ body: { suggestion } })));
    },
    [`PATCH ${SERVER}/eve/v1/web/next-step*`]: ({ url, body }: Request) => {
      server.used.push({ conversation: new URL(url).searchParams.get("conversation")!, ...JSON.parse(body!) as NextStepUse });
      return { status: 204 };
    },
    [`GET ${SERVER}/eve/v1/web*`]: ({ url }: Request) => ({ body: { messages: talks[new URL(url).searchParams.get("conversation") ?? "chat"]!, handled: [...server.sent.keys()] } satisfies ChatHistory }),
    [`POST ${SERVER}/eve/v1/web`]: ({ body }: Request) => {
      if (server.refuses) return { status: 503 };
      const { id: place, messages: [{ id, parts }] } = JSON.parse(body!) as { id: string; messages: [{ id: string; parts: { text?: string }[] }] };
      const text = parts.at(-1)!.text ?? "";
      server.sent.set(id, text);
      talks[place]!.push(say(id, "user", text), say(`reply:${id}:s:t`, "assistant", server.reply));
      return { headers: { "content-type": "text/event-stream" }, body: `data: ${JSON.stringify({ type: "text-delta", id: "r", delta: server.reply })}\n\n` };
    },
  };
  const app = await open("./App.tsx", {
    ...device, storage: { token: "session.signature", "welcomed:org": "1" }, clock: {}, modules: { nsh: { announce: (message: string) => { server.heard.push(message); } } },
    // The first route that fits answers.
    network: { ...network, ...routes, ...network },
  });
  await app.waitFor("id:job-stock");
  if (!app.count("id:composer")) await app.press("id:ask");
  await app.waitFor("text:Hi, I'm Waka.");
  return {
    app, server,
    /** Sends words and reads the reply. */
    async write(text: string) {
      await app.type("id:composer", text);
      await app.press("role:button[Send]");
      await app.waitFor(`text:${server.reply}`);
    },
    /** Answers the oldest request that still waits. */
    async suggest(suggestion: string | null = WORDS) {
      await app.waitUntil(() => waiting.length > 0);
      waiting.shift()!(suggestion);
      await app.clock!.runFor(100);
    },
    /** Longer than the app ever waits before it asks. */
    later: () => app.clock!.runFor(20_000),
  };
}

test("shows what to write next after a reply, and on a computer Tab puts it into the message", async () => {
  const { app, server, write, suggest } = await start(COMPUTER);
  await write("List the invoices");
  await suggest();
  await app.waitFor(SHOWN);
  const [message] = server.sent.keys();
  expect(server.asked).toEqual([{ message, client: "app", conversation: "chat" }]);
  expect(server.heard).toEqual([`Suggested next message: "${WORDS}". Press Tab to use it or Escape to dismiss it.`]);

  // Shift+Tab leaves the composer, and Tab comes back to it.
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("ctrl+tab");
  expect(app.value("id:composer")).toBe("");
  expect(app.shows(SHOWN)).toBe(true);
  await app.keyboard.press("tab");
  expect(app.value("id:composer")).toBe(WORDS);
  expect(app.count("id:next-step")).toBe(0);
  expect(server.sent.size).toBe(1);

  await app.type("id:composer", " And by how much?");
  await app.submit("id:composer");
  await app.waitUntil(() => server.used.length === 3);
  expect([...server.sent.values()]).toEqual(["List the invoices", `${WORDS} And by how much?`]);
  expect(server.used).toEqual([
    { conversation: "chat", action: "shown" }, { conversation: "chat", action: "accepted", method: "keyboard" }, { conversation: "chat", action: "sent", edited: true },
  ]);
  expect(server.heard.length).toBe(1);
});

test("goes for good on Escape, which then means what it always does", async () => {
  const { app, server, write, suggest, later } = await start(COMPUTER);
  await write("List the invoices");
  await suggest();
  await app.keyboard.press("escape");
  expect(app.count("id:next-step")).toBe(0);
  expect(app.value("id:composer")).toBe("");
  await later();
  expect(app.count("id:next-step")).toBe(0);
  expect(server.asked.length).toBe(1);
  expect(server.used).toEqual([{ conversation: "chat", action: "shown" }, { conversation: "chat", action: "dismissed" }]);
  // Tab moves on again.
  await app.keyboard.press("tab");
  expect(app.value("id:composer")).toBe("");
});

test("leaves the keys to an open panel", async () => {
  const { app, write, suggest } = await start(COMPUTER);
  await write("List the invoices");
  await app.press("role:button[New job]");
  await suggest();
  await app.keyboard.press("tab");
  await app.keyboard.press("escape");
  await app.waitFor("text:What should Waka do?", { state: "gone" });
  expect(app.value("id:composer")).toBe("");
  expect(app.shows(SHOWN)).toBe(true);
});

test("has an arrow on a phone, and stays while the person only goes to the field", async () => {
  const { app, server, write, suggest } = await start(PHONE);
  await write("List the invoices");
  await suggest();
  expect(server.heard).toEqual([`Suggested next message: "${WORDS}".`]);
  await app.type("id:composer", "");
  expect(app.shows(SHOWN)).toBe(true);
  expect(app.value("id:composer")).toBe("");
  await app.press("role:button[Use suggestion]");
  expect(app.value("id:composer")).toBe(WORDS);
  expect(server.sent.size).toBe(1);
  await app.press("role:button[Send]");
  await app.waitUntil(() => server.used.length === 3);
  expect(server.used.slice(1)).toEqual([{ conversation: "chat", action: "accepted", method: "touch" }, { conversation: "chat", action: "sent", edited: false }]);
});

test("takes Tab from the keyboard of a tablet too", async () => {
  const { app, write, suggest } = await start(TABLET);
  await write("List the invoices");
  await suggest();
  expect(app.count("role:button[Use suggestion]")).toBe(1);
  await app.type("id:composer", "");
  await app.keyboard.press("tab");
  expect(app.value("id:composer")).toBe(WORDS);
});

test("gives way to whatever the person begins, also while it is on its way", async () => {
  const upload = { url: `/api/orgs/org/uploads/${"b".repeat(24)}/a.txt`, filename: "a.txt", mediaType: "text/plain", size: 1 } satisfies ChatUpload;
  const network = { [`POST ${SERVER}/api/orgs/org/uploads*`]: { body: upload } };
  const begin: Record<string, (app: Awaited<ReturnType<typeof start>>["app"]) => Promise<void>> = {
    async words(app) {
      await app.type("id:composer", "A");
      await app.clear("id:composer");
    },
    async file(app) {
      await app.paste("id:composer", { files: [new URL("./nsh.json", import.meta.url).href] });
      await app.press("role:button[Remove nsh.json]");
    },
    async voice(app) {
      await app.press("role:button[Speak]");
      await app.press("role:button[Discard recording]");
    },
    // The draft on Windows holds only what an input method has finished.
    async pinyin(app) {
      await app.compose("id:composer", "ni");
      await app.compose("id:composer", "");
    },
  };
  for (const [what, act] of Object.entries(begin)) {
    const { app, server, write, suggest, later } = await start(what === "pinyin" ? { ...COMPUTER, platform: "windows" } : COMPUTER, { network });
    await write("List the invoices");
    await suggest();
    expect(app.shows(SHOWN)).toBe(true);
    await act(app);
    await app.waitFor("id:composer");
    expect([what, app.count("id:next-step")]).toEqual([what, 0]);

    server.reply = "None is.";
    await write("Is one of them late?");
    await app.waitUntil(() => server.asked.length === 2);
    await act(app);
    await suggest("Pay them all");
    await later();
    expect([what, app.count("id:next-step"), app.value("id:composer")]).toEqual([what, 0, ""]);
    expect([server.asked.length, server.used.filter(({ action }) => action === "shown").length]).toEqual([2, 1]);
  }
});

test("never touches a draft that was written before the answer came", async () => {
  const { app, server, write, suggest } = await start(PHONE);
  await write("List the invoices");
  await app.waitUntil(() => server.asked.length === 1);
  await app.type("id:composer", "Thanks, and");
  await suggest();
  expect(app.value("id:composer")).toBe("Thanks, and");
  expect(app.count("id:next-step")).toBe(0);
  expect(server.used).toEqual([]);
});

test("keeps the suggestions of two conversations apart, and asks once for each reply", async () => {
  for (const device of [COMPUTER, PHONE]) {
    const { app, server, write, suggest, later } = await start(device);
    const go = async (to: string) => {
      if (device === PHONE) await app.press("role:button[Back]");
      await app.press(to);
    };
    await go("id:job-stock");
    await app.waitFor("text:Shelf 4 is empty.");
    await write("List the invoices");
    await app.waitUntil(() => server.asked.length === 1);
    // It comes while another conversation is open.
    await go("id:job-prices");
    await app.waitFor("text:Mia raised two prices.");
    await suggest();
    await later();
    expect(app.count("id:next-step")).toBe(0);
    await go("id:ask");
    await app.waitFor("text:Hi, I'm Waka.");
    expect(app.count("id:next-step")).toBe(0);
    expect([server.used, server.heard]).toEqual([[], []]);

    for (const _ of [1, 2]) {
      await go("id:job-stock");
      await app.waitFor(SHOWN);
      await later();
      await go("id:job-prices");
      await app.waitFor("text:Mia raised two prices.");
      expect(app.count("id:next-step")).toBe(0);
    }
    expect(server.asked.map(({ conversation }) => conversation)).toEqual(["stock"]);
    expect(server.used).toEqual([{ conversation: "stock", action: "shown" }]);
    expect(server.heard.length).toBe(1);

    // The other one has its own, and what became of the first stays as it was.
    server.reply = "Two went up.";
    await write("How many?");
    await suggest("Put them back");
    await app.waitFor("text:Put them back");
    await go("id:job-stock");
    await app.waitFor(SHOWN);
    await app.type("id:composer", "A");
    await go("id:job-prices");
    await app.waitFor("text:Put them back");
    await go("id:job-stock");
    await app.waitFor("text:List the invoices");
    await later();
    expect(app.count("id:next-step")).toBe(0);
    expect(server.asked.length).toBe(2);
  }
});

test("asks only for a reply that came while the conversation was open, and later when somebody else wrote", async () => {
  const { app, server, later } = await start(COMPUTER);
  const { chat, stock } = server.talks;
  // The browser asks right after its own reply, so the app lets it.
  chat!.push(say("web", "user", "List the invoices"), say("reply:web:s:t", "assistant", "A, B and C are open."));
  await app.clock!.runFor(30_000);
  await app.waitFor("text:A, B and C are open.");
  expect(server.asked).toEqual([]);
  await app.clock!.runFor(8_000);
  expect(server.asked).toEqual([{ message: "web", client: "app", conversation: "chat" }]);

  // It came while nobody looked at the job here. The job was read before, so what is new shows only a moment after it opens.
  await app.press("id:job-stock");
  await app.waitFor("text:Shelf 4 is empty.");
  await app.press("id:ask");
  await app.waitFor("text:A, B and C are open.");
  stock!.push(say("late", "user", "Order more"), say("reply:late:s:t", "assistant", "12 are on the way."));
  await app.press("id:job-stock");
  await app.waitFor("text:12 are on the way.");
  await later();
  // The app reads the member's own chat now and then while another page shows, so its page looks again.
  chat!.push(say("missed", "user", "Thanks"), say("reply:missed:s:t", "assistant", "You're welcome."));
  await app.press("id:ask");
  await app.waitFor("text:You're welcome.");
  await later();
  await app.press("id:job-stock");
  await app.waitFor("text:12 are on the way.");
  // The result of a task is nobody's reply.
  stock!.push(say("run-1", "assistant", "Shelf 5 is empty."));
  await app.clock!.runFor(30_000);
  await app.waitFor("text:Shelf 5 is empty.");
  await later();
  expect(server.asked.length).toBe(1);
});

test("waits while nobody can see the window, and asks and counts nothing twice afterwards", async () => {
  const { app, server, write, suggest, later } = await start(COMPUTER);
  await app.setLifecycle("background");
  await write("List the invoices");
  await later();
  expect(server.asked).toEqual([]);
  // Another window has the keyboard, and this one shows.
  await app.setLifecycle("inactive");
  await suggest();
  expect(app.shows(SHOWN)).toBe(true);
  await app.setLifecycle("background");
  expect(app.count("id:next-step")).toBe(0);
  await app.setLifecycle("active");
  await later();
  expect(app.shows(SHOWN)).toBe(true);
  expect([server.asked.length, server.used.length, server.heard.length]).toEqual([1, 1, 1]);
});

test("asks nothing when a reply is missing, was stopped or waits for the person, and shows nothing without an answer", async () => {
  const quiet = async ({ app, server, later }: Awaited<ReturnType<typeof start>>, asked = 0) => {
    await later();
    expect(server.asked.length).toBe(asked);
    expect(app.count("id:next-step")).toBe(0);
    expect(server.used).toEqual([]);
  };
  // The server did not take the message, and the words are back in the composer.
  const refused = await start(COMPUTER);
  refused.server.refuses = true;
  refused.server.talks.chat!.push(say("earlier", "user", "Hello"), say("reply:earlier:s:t", "assistant", "Hi Ann."));
  await refused.app.type("id:composer", "List the invoices");
  await refused.app.press("role:button[Send]");
  await refused.app.waitFor("role:alert");
  await refused.app.clear("id:composer");
  await quiet(refused);

  // The person stopped it, and what was written until then stays.
  let answer = () => {};
  const stopped = await start(COMPUTER, { network: {
    [`DELETE ${SERVER}/eve/v1/web*`]: () => { answer(); return { status: 202 }; },
    [`POST ${SERVER}/eve/v1/web`]: ({ body }: Request) => {
      const [{ id }] = JSON.parse(body!).messages;
      return new Promise((done) => {
        answer = () => { stopped.server.talks.chat!.push(say(id, "user", "List the invoices"), say(`reply:${id}:s:t`, "assistant", "A, B")); done({ status: 200, body: "" }); };
      });
    },
  } });
  await stopped.app.type("id:composer", "List the invoices");
  await stopped.app.press("role:button[Send]");
  await stopped.app.press("role:button[Stop]");
  await stopped.app.waitFor("text:A, B");
  await quiet(stopped);

  // A question, and a sign-in after which Waka goes on.
  const signIn = chatSignInMarkdown("I need your Notion account.", "Notion", `${SERVER}/connect/notion`);
  for (const reply of [`Which report?\n\n1. Sales\n2. Stock\n\n${promptAnswers("ask", ["sales", "stock"])}`, signIn]) {
    const asks = await start(COMPUTER, { reply });
    await asks.app.type("id:composer", "Send the report");
    await asks.app.press("role:button[Send]");
    await asks.app.waitUntil(() => asks.server.sent.size === 1);
    await quiet(asks);
  }

  // A request that waits in another chat app stands in this conversation as well.
  const items: WaitingRequests["items"] = [{ key: "a".repeat(64), platform: "telegram", text: "Send 3 emails?", options: [{ id: "approve", label: "Approve" }] }];
  const away = await start(COMPUTER, { network: { [`GET ${SERVER}/eve/v1/web/requests`]: { body: { items } satisfies WaitingRequests } } });
  await away.app.waitFor("text:Send 3 emails?");
  await away.write("List the invoices");
  await quiet(away);

  // Another page has it, the server has none or fails, or nothing comes back.
  for (const response of [{ body: { suggestion: null } }, { status: 500, body: "" }, { error: "offline" }]) {
    let asked = 0;
    const none = await start(COMPUTER, { network: { [`POST ${SERVER}/eve/v1/web/next-step*`]: () => { asked += 1; return response; } } });
    await none.write("List the invoices");
    await quiet(none);
    expect(asked).toBe(1);
  }
});

test("counts a suggestion as sent once the server has it, and not when the person wrote something else", async () => {
  const { app, server, write, suggest } = await start(COMPUTER);
  await write("List the invoices");
  await suggest();
  await app.keyboard.press("tab");
  server.refuses = true;
  await app.submit("id:composer");
  // The words come back, for the person to send again.
  await app.waitFor("role:alert");
  expect(app.value("id:composer")).toBe(WORDS);
  expect(server.used.map(({ action }) => action)).toEqual(["shown", "accepted"]);
  server.refuses = false;
  server.reply = "None is.";
  await app.submit("id:composer");
  await app.waitFor("text:None is.");
  expect(server.used.slice(2)).toEqual([{ conversation: "chat", action: "sent", edited: false }]);

  await suggest("Pay them all");
  await app.waitFor("text:Pay them all");
  await app.keyboard.press("tab");
  await app.clear("id:composer");
  server.reply = "You're welcome.";
  await write("Thanks");
  expect(server.used.slice(3).map(({ action }) => action)).toEqual(["shown", "accepted"]);
});
