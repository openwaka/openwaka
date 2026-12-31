import { expect, open, test } from "nsh/test";

import type { ChatHistory, Job, JobList, MemberContext, NextStepActionReply, NextStepActionRequest, NextStepReply, NextStepShownRequest, NextStepStateReply, NextStepUse, WaitingRequests } from "../../packages/protocol/src/api";
import type { ChatUpload } from "../../packages/protocol/src/chat-upload-limits";
import type { NextStepActionSetView } from "../../packages/protocol/src/next-step-actions";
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
const job = (id: string, title: string): Job => ({ id, title, service: null, state: "idle", at: "2026-12-20T08:00:00Z", from: null, task: null, conversation: true, cancels: 0, reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null });

/**
 * Opens a member's chat on a server that keeps each reply at once. A suggestion comes when the test gives one with `suggest`.
 * `talks` are the member's own chat and those about their two jobs.
 */
async function start(device: Options, { reply = "A, B and C are open.", network = {} as Network | ((server: { talks: Record<string, ChatHistory["messages"]>; sent: Map<string, string> }) => Network) } = {}) {
  const talks: Record<string, ChatHistory["messages"]> = {
    chat: [say("hello", "assistant", "Hi, I'm Setall.")], stock: [say("stock", "assistant", "Shelf 4 is empty.")], prices: [say("prices", "assistant", "Mia raised two prices.")],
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
  const extra = typeof network === "function" ? network(server) : network;
  const waiting: ((reply: NextStepReply) => void)[] = [];
  const routes: Network = {
    [`GET ${SERVER}/api/me/context?user&goals&activity`]: { body: { orgId: "org", organizations: [{ id: "org", name: "Green Foods", role: "member" }], user: { name: "Ann Lee", image: null } } satisfies MemberContext },
    [`GET ${SERVER}/api/orgs/org/jobs`]: { body: { mine: [job("stock", "Stock check"), job("prices", "Prices")], team: [] } satisfies JobList },
    [`POST ${SERVER}/eve/v1/web/next-step*`]: ({ url }: Request) => {
      server.asked.push(Object.fromEntries(new URL(url).searchParams));
      return new Promise((answer) => waiting.push((reply) => answer({ body: reply })));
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
    network: { ...extra, ...routes, ...extra },
  });
  await app.waitFor("id:job-stock");
  if (!app.count("id:composer")) await app.press("id:ask");
  await app.waitFor("text:Hi, I'm Setall.");
  return {
    app, server,
    /** Sends words and reads the reply. */
    async write(text: string) {
      await app.type("id:composer", text);
      await app.press("role:button[Send]");
      await app.waitFor(`text:${server.reply}`);
    },
    /** Answers the oldest request that still waits. */
    async suggest(suggestion: string | null = WORDS, actionSet?: NextStepActionSetView | null) {
      await app.waitUntil(() => waiting.length > 0);
      waiting.shift()!({ suggestion, ...(actionSet !== undefined ? { actionSet } : {}) });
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
  await app.keyboard.press("mod+k");
  await app.waitFor("id:search");
  await suggest();
  await app.keyboard.press("tab");
  await app.keyboard.press("escape");
  await app.waitFor("id:search", { state: "gone" });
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
    await app.waitFor("text:Hi, I'm Setall.");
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

  // A question, and a sign-in after which Setall goes on.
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
  // The person takes the words back into the composer, and they are still the suggestion.
  await app.waitFor("id:unsent");
  await app.press(`role:button[Edit ${WORDS}]`);
  await app.waitUntil(() => app.value("id:composer") === WORDS);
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

test("offers a phone one thing at a time: buttons under the reply, or words in the field", async () => {
  const { app, server, write, suggest } = await start(PHONE);
  await write("List the invoices");
  const [id] = server.sent.keys();
  await suggest(WORDS, { token: "tok-buttons-1234", replyId: `reply:${id}:s:t`, status: "open", actions: [{ kind: "prompt", label: "Compare 3 peers" }] });
  await app.waitFor("text:Compare 3 peers");
  expect([app.count("id:next-step"), server.heard, server.used]).toEqual([0, [], []]);
});

test("renders 1–3 follow-up buttons, keeps them when typing drops ghost text, and counts shown once in foreground", async () => {
  const shownPosts: NextStepShownRequest[] = [];
  const actionSet = (replyId: string, token = "tok-buttons-1234"): NextStepActionSetView => ({
    token,
    replyId,
    status: "open",
    actions: [
      { kind: "schedule", label: "Weekdays 09:00 here" },
      { kind: "prompt", label: "Compare 3 peers" },
    ],
  });
  let savedSet: NextStepActionSetView | null = null;
  const { app, server, write, suggest } = await start(COMPUTER, {
    network: {
      [`GET ${SERVER}/eve/v1/web/next-step*`]: () => ({ body: { actionSet: savedSet } satisfies NextStepStateReply }),
      [`POST ${SERVER}/eve/v1/web/next-step/shown`]: ({ body }: Request) => {
        const parsed = JSON.parse(body!) as NextStepShownRequest;
        shownPosts.push(parsed);
        if (savedSet?.token === parsed.token) savedSet = { ...savedSet, shown: true };
        return { status: 204 };
      },
    },
  });

  await write("List the invoices");
  const [firstId] = server.sent.keys();
  // User starts typing and clears before POST returns: ghost text is dropped, but action buttons still appear.
  await app.waitUntil(() => server.asked.length === 1);
  await app.type("id:composer", "A");
  await app.clear("id:composer");
  savedSet = actionSet(`reply:${firstId}:s:t`);
  await suggest("Send reminders", savedSet);

  expect(app.count("id:next-step")).toBe(0);
  await app.waitFor("id:next-step-action-0");
  expect(app.shows("text:Weekdays 09:00 here")).toBe(true);
  expect(app.shows("text:Compare 3 peers")).toBe(true);
  await app.waitUntil(() => shownPosts.length === 1);
  expect(shownPosts).toEqual([{ token: "tok-buttons-1234", conversation: "chat", client: "app" }]);

  // Switching conversations or going background/active does not double-count shown.
  await app.press("id:job-stock");
  await app.waitFor("text:Shelf 4 is empty.");
  await app.press("id:ask");
  await app.waitFor("id:next-step-action-0");
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.clock!.runFor(200);
  expect(shownPosts.length).toBe(1);

  // Sending a new user message retires the open buttons.
  server.reply = "All clear.";
  await write("Thanks");
  expect(app.count("id:next-step-actions")).toBe(0);
});

test("clicks a prompt button, keeps waiting while receipt is pending before reply, and never returns button text on failure", async () => {
  const clicks: NextStepActionRequest[] = [];
  const setId = "prompt-111111";
  const dispatchedId = `next-step-${setId.slice(0, 12)}`;
  let savedSet: NextStepActionSetView | null = null;
  let deliverReply = false;
  let watchCount = 0;

  const { app, server, write, suggest } = await start(COMPUTER, {
    network: (server) => ({
      [`GET ${SERVER}/eve/v1/web/next-step*`]: () => ({ body: { actionSet: savedSet } satisfies NextStepStateReply }),
      [`POST ${SERVER}/eve/v1/web/next-step/shown`]: { status: 204 },
      [`POST ${SERVER}/eve/v1/web/next-step/action`]: ({ body }: Request) => {
        const parsed = JSON.parse(body!) as NextStepActionRequest;
        clicks.push(parsed);
        savedSet = null;
        server.talks.chat!.push(say(dispatchedId, "user", "Compare 3 peers in detail"));
        return { status: 202, body: { status: "dispatched", messageId: dispatchedId, text: "Compare 3 peers in detail", actionSet: null } satisfies NextStepActionReply };
      },
      [`GET ${SERVER}/eve/v1/web*`]: ({ url }: Request) => {
        const query = new URL(url).searchParams;
        const watch = query.get("watch");
        if (watch === dispatchedId) {
          watchCount += 1;
          if (deliverReply && !server.talks.chat!.some((m) => m.id === `reply:${dispatchedId}:s:t`)) {
            server.talks.chat!.push(say(`reply:${dispatchedId}:s:t`, "assistant", "Peer A, Peer B and Peer C compared."));
          }
        }
        return {
          body: {
            messages: server.talks[query.get("conversation") ?? "chat"]!,
            pending: watch === dispatchedId && !deliverReply ? [watch] : [],
            handled: watch === dispatchedId && deliverReply ? [watch] : [...server.sent.keys()],
          } satisfies ChatHistory,
        };
      },
    }),
  });

  await write("Check our pricing");
  const [firstId] = server.sent.keys();
  savedSet = { token: setId, replyId: `reply:${firstId}:s:t`, status: "open", actions: [{ kind: "prompt", label: "Compare 3 peers" }] };
  await suggest(null, savedSet);
  await app.waitFor("id:next-step-action-0");

  await app.press("id:next-step-action-0");
  await app.waitUntil(() => clicks.length === 1);
  expect(clicks[0]).toEqual({ token: setId, index: 0, conversation: "chat", client: "app" });
  expect(app.count("id:next-step-actions")).toBe(0);
  // While receipt is pending (before reply arrives), client keeps polling and stays in sending state without settling early.
  await app.clock!.runFor(1_500);
  expect(watchCount).toBeGreaterThanOrEqual(2);
  expect(app.shows("text:Compare 3 peers in detail")).toBe(true);
  expect(app.shows("text:Peer A, Peer B and Peer C compared.")).toBe(false);
  expect(app.count("role:button[Stop]")).toBe(1);

  deliverReply = true;
  await app.clock!.runFor(2_500);
  await app.waitFor("text:Peer A, Peer B and Peer C compared.");
  expect(app.value("id:composer")).toBe("");
});

test("runs a schedule button through setting, waiting confirmation with card, polling via whileOpen, and opens the created job natively", async () => {
  const setId = "sched-222222";
  const dispatchedId = `next-step-${setId.slice(0, 12)}`;
  const taskId = "task-daily-brief-1";
  let savedSet: NextStepActionSetView | null = null;
  let stateReads = 0;
  let jobListed = false;

  const { app, server, write, suggest } = await start(COMPUTER, {
    network: (server) => ({
      [`GET ${SERVER}/api/orgs/org/jobs`]: () => ({
        body: {
          mine: [
            job("stock", "Stock check"),
            job("prices", "Prices"),
            ...(jobListed ? [{
              ...job(taskId, "Daily invoice brief"),
              task: { id: taskId, status: "active", visibility: "personal", canManage: true, schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "09:00" }, channel: "web", room: null },
            } satisfies Job] : []),
          ],
          team: [],
        } satisfies JobList,
      }),
      [`GET ${SERVER}/api/orgs/org/jobs/${taskId}`]: { body: { ...job(taskId, "Daily invoice brief"), results: [] } },
      [`GET ${SERVER}/eve/v1/web/next-step*`]: () => {
        stateReads += 1;
        return { body: { actionSet: savedSet } satisfies NextStepStateReply };
      },
      [`POST ${SERVER}/eve/v1/web/next-step/shown`]: { status: 204 },
      [`POST ${SERVER}/eve/v1/web/next-step/action`]: () => {
        savedSet = {
          token: setId,
          replyId: "r-s",
          status: "claimed",
          chosenIndex: 0,
          actions: [{ kind: "schedule", label: "Weekdays 09:00 here (confirm spend)" }],
          scheduleState: { status: "setting" },
        };
        server.talks.chat!.push(say(dispatchedId, "user", "Weekdays 09:00 here (confirm spend)"));
        return { status: 202, body: { status: "dispatched", messageId: dispatchedId, text: "Weekdays 09:00 here (confirm spend)", actionSet: savedSet } satisfies NextStepActionReply };
      },
      [`GET ${SERVER}/eve/v1/web*`]: ({ url }: Request) => ({
        body: {
          messages: server.talks[new URL(url).searchParams.get("conversation") ?? "chat"] ?? [],
          pending: savedSet?.scheduleState?.status === "setting" ? [dispatchedId] : [],
          handled: [...server.sent.keys(), ...(savedSet?.scheduleState?.status !== "setting" ? [dispatchedId] : [])],
        } satisfies ChatHistory,
      }),
    }),
  });

  await write("Give me a daily invoice briefing");
  const [firstId] = server.sent.keys();
  savedSet = { token: setId, replyId: `reply:${firstId}:s:t`, status: "open", actions: [{ kind: "schedule", label: "Weekdays 09:00 here (confirm spend)" }] };
  await suggest(null, savedSet);
  await app.waitFor("id:next-step-action-0");

  await app.press("id:next-step-action-0");
  // Setting status stays visible even while chat.sending() is true!
  await app.waitFor("id:next-step-schedule-status >> text:Setting up…");

  // Transition to waiting_confirmation + an open approval card: BOTH status and approval card stay visible together.
  savedSet = { ...savedSet, status: "claimed", chosenIndex: 0, scheduleState: { status: "waiting_confirmation" } };
  server.talks.chat!.push(say(`reply:${dispatchedId}:s:t`, "assistant", `Confirm spend cap up to $0.50 per run?\n\n1. Approve\n2. Deny\n\n${promptAnswers("cap-1", ["approve", "deny"])}`));
  await app.clock!.runFor(2_200);
  await app.waitFor("id:next-step-schedule-status >> text:Waiting for your confirmation before saving.");
  await app.waitFor("id:approval >> text:Confirm spend cap up to $0.50 per run?");

  // Polling pauses while in background.
  const readsBeforeBg = stateReads;
  await app.setLifecycle("background");
  await app.clock!.runFor(10_000);
  expect(stateReads).toBe(readsBeforeBg);

  // Returning to foreground resumes polling and settles to scheduled, then View or cancel opens the native job page.
  jobListed = true;
  savedSet = {
    ...savedSet,
    status: "claimed",
    chosenIndex: 0,
    scheduleState: { status: "scheduled", taskId, summaryLabel: "Weekdays 09:00 (Beijing time) here", nextRunLabel: "2026-12-30 09:00" },
  };
  await app.setLifecycle("active");
  await app.waitFor("id:next-step-schedule-status >> text:Scheduled: Weekdays 09:00 (Beijing time) here. Next run: 2026-12-30 09:00.");
  const readsAfterSettled = stateReads;
  await app.clock!.runFor(6_000);
  expect(stateReads).toBe(readsAfterSettled);

  await app.press("role:button[View or cancel]");
  await app.waitFor("id:job");
  expect(app.shows("text:Daily invoice brief")).toBe(true);
});

test("keeps an in-flight click across page recreation and recovers from 409/network drop without 30s wait", async () => {
  const token = "tok-rebuild-12345";
  const dispatchedId = `next-step-${token.slice(0, 12)}`;
  const token2 = "tok-offline-12345";
  const dispatchedId2 = `next-step-${token2.slice(0, 12)}`;
  let savedSet: NextStepActionSetView | null = null;
  let actionPosts = 0;
  let releaseClick: (() => void) | null = null;
  let networkMode: "hold" | "offline-accepted" = "hold";

  const { app, server, write, suggest } = await start(PHONE, {
    network: (server) => ({
      [`GET ${SERVER}/eve/v1/web/next-step*`]: () => ({ body: { actionSet: savedSet } satisfies NextStepStateReply }),
      [`POST ${SERVER}/eve/v1/web/next-step/shown`]: { status: 204 },
      [`POST ${SERVER}/eve/v1/web/next-step/action`]: () => {
        actionPosts += 1;
        if (networkMode === "offline-accepted") {
          // Server accepted click and appended user message + receipt, but response was lost on the phone.
          savedSet = null;
          server.talks.chat!.push(say(dispatchedId2, "user", "Run follow-up"));
          return { error: "offline" };
        }
        return new Promise((resolve) => {
          releaseClick = () => {
            savedSet = null;
            server.talks.chat!.push(say(dispatchedId, "user", "Compare 3 peers"), say(`reply:${dispatchedId}:s:t`, "assistant", "Done after rebuild."));
            resolve({ status: 202, body: { status: "dispatched", messageId: dispatchedId, text: "Compare 3 peers", actionSet: null } satisfies NextStepActionReply });
          };
        });
      },
      [`GET ${SERVER}/eve/v1/web*`]: ({ url }: Request) => {
        const query = new URL(url).searchParams;
        const watch = query.get("watch");
        const messages = server.talks[query.get("conversation") ?? "chat"] ?? [];
        if (networkMode === "offline-accepted" && watch === dispatchedId2 && !messages.some((m) => m.id === `reply:${dispatchedId2}:s:t`)) {
          messages.push(say(`reply:${dispatchedId2}:s:t`, "assistant", "Recovered right away."));
        }
        return {
          body: {
            messages,
            pending: [],
            handled: [
              ...server.sent.keys(),
              ...(messages.some((m) => m.id === `reply:${dispatchedId}:s:t`) ? [dispatchedId] : []),
              ...(messages.some((m) => m.id === `reply:${dispatchedId2}:s:t`) ? [dispatchedId2] : []),
            ],
          } satisfies ChatHistory,
        };
      },
    }),
  });

  // 1. In-flight click survives leaving AskPage and returning before 202 resolves.
  await write("List the invoices");
  const [firstId] = server.sent.keys();
  savedSet = { token, replyId: `reply:${firstId}:s:t`, status: "open", actions: [{ kind: "prompt", label: "Compare 3 peers" }] };
  await suggest(null, savedSet);
  await app.waitFor("id:next-step-action-0");

  await app.press("id:next-step-action-0");
  await app.waitUntil(() => actionPosts === 1 && releaseClick !== null);
  await app.press("role:button[Back]");
  await app.press("id:ask");
  await app.waitFor("id:next-step-action-0");
  expect(app.enabled("id:next-step-action-0")).toBe(false);
  expect(actionPosts).toBe(1);
  releaseClick!();
  await app.clock!.runFor(600);
  await app.waitFor("text:Done after rebuild.");

  // 2. Network drop after server accepted click: reconciles via GET + refresh and immediately follows `next-step-...` without 30s wait.
  networkMode = "offline-accepted";
  server.reply = "Second answer.";
  await write("Check another vendor");
  const secondId = [...server.sent.keys()].at(-1)!;
  savedSet = { token: token2, replyId: `reply:${secondId}:s:t`, status: "open", actions: [{ kind: "prompt", label: "Run follow-up" }] };
  await suggest(null, savedSet);
  await app.waitFor("id:next-step-action-0");

  await app.press("id:next-step-action-0");
  await app.clock!.runFor(1_000);
  await app.waitFor("text:Recovered right away.");
  expect(app.count("id:next-step-actions")).toBe(0);
});

test("restores saved buttons on reopen without re-counting shown, handles 410 expired and 503 retryable errors", async () => {
  const shownPosts: NextStepShownRequest[] = [];
  let actionStatus = 503;
  const restored: NextStepActionSetView = {
    token: "tok-restored-1234",
    replyId: "hello",
    status: "open",
    shown: true,
    actions: [{ kind: "prompt", label: "Dig deeper" }],
  };
  const { app } = await start(COMPUTER, {
    network: {
      [`GET ${SERVER}/eve/v1/web/next-step*`]: { body: { actionSet: restored } satisfies NextStepStateReply },
      [`POST ${SERVER}/eve/v1/web/next-step/shown`]: ({ body }: Request) => {
        shownPosts.push(JSON.parse(body!) as NextStepShownRequest);
        return { status: 204 };
      },
      [`POST ${SERVER}/eve/v1/web/next-step/action`]: () => ({ status: actionStatus, body: { status: actionStatus === 410 ? "expired" : "failed" } }),
    },
  });

  await app.waitFor("id:next-step-action-0");
  expect(app.shows("text:Dig deeper")).toBe(true);
  await app.clock!.runFor(200);
  expect(shownPosts).toEqual([]);

  // 503 keeps the button visible with a retryable alert.
  await app.press("id:next-step-action-0");
  await app.waitFor("role:alert");
  expect(app.count("id:next-step-action-0")).toBe(1);

  // 410 clears the buttons and shows the expired notice.
  actionStatus = 410;
  await app.press("id:next-step-action-0");
  await app.waitFor("text:These buttons have expired. Just tell me directly.");
  expect(app.count("id:next-step-action-0")).toBe(0);
});

test("supports next-step buttons in a personal job chat and opens current job options on View or cancel", async () => {
  const token = "tok-job-panel-1234";
  const taskId = "task-stock-1";
  const shownPosts: NextStepShownRequest[] = [];
  const actionPosts: NextStepActionRequest[] = [];
  const stockJob: Job = {
    ...job("stock", "Stock check"),
    task: {
      id: taskId,
      status: "active",
      schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "09:00" },
      channel: "web",
      visibility: "personal",
      room: null,
      canManage: true,
    },
  };
  let savedSet: NextStepActionSetView | null = null;

  const { app, server, write, suggest } = await start(COMPUTER, {
    network: {
      [`GET ${SERVER}/api/orgs/org/jobs`]: { body: { mine: [stockJob, job("prices", "Prices")], team: [] } satisfies JobList },
      [`GET ${SERVER}/api/orgs/org/jobs/stock`]: { body: { results: [] } },
      [`GET ${SERVER}/eve/v1/web/next-step*`]: ({ url }: Request) => ({
        body: { actionSet: new URL(url).searchParams.get("conversation") === "stock" ? savedSet : null } satisfies NextStepStateReply,
      }),
      [`POST ${SERVER}/eve/v1/web/next-step/shown`]: ({ body }: Request) => {
        shownPosts.push(JSON.parse(body!) as NextStepShownRequest);
        return { status: 204 };
      },
      [`POST ${SERVER}/eve/v1/web/next-step/action`]: ({ body }: Request) => {
        const parsed = JSON.parse(body!) as NextStepActionRequest;
        actionPosts.push(parsed);
        savedSet = {
          token,
          replyId: savedSet!.replyId,
          status: "claimed",
          chosenIndex: parsed.index,
          actions: savedSet!.actions,
          scheduleState: { status: "scheduled", taskId, summaryLabel: "Daily 09:00 here", nextRunLabel: "2026-12-30 09:00" },
        };
        return { status: 202, body: { status: "dispatched", messageId: `next-step-${token.slice(0, 12)}`, text: "Daily 09:00 here", actionSet: savedSet } satisfies NextStepActionReply };
      },
    },
  });

  await app.press("id:job-stock");
  await app.waitFor("text:Shelf 4 is empty.");
  await write("Summarize shelf 4 stock");
  const jobMsgId = [...server.sent.keys()].at(-1)!;
  savedSet = { token, replyId: `reply:${jobMsgId}:s:t`, status: "open", actions: [{ kind: "schedule", label: "Daily 09:00 here" }] };
  await suggest(null, savedSet);
  await app.waitFor("id:next-step-action-0");
  expect(shownPosts).toEqual([{ token, client: "app", conversation: "stock" }]);

  await app.press("id:next-step-action-0");
  expect(actionPosts).toEqual([{ token, index: 0, client: "app", conversation: "stock" }]);
  await app.waitFor("role:button[View or cancel]");
  await app.press("role:button[View or cancel]");
  await app.waitFor("text:Pause");
});
