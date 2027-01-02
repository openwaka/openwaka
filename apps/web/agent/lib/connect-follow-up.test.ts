import { db, setGoalPeople, startGoal, tables, webConversationThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import { emptySessionView, foldEvents } from "eve/events";
import { SessionNotActiveError } from "eve/sessions";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { deliverChatConnectCallback, setConnectCallbackDeliveryForTests } from "../../lib/chat-connect-callback";
import type { CallbackDelivery } from "../../lib/connect-link";
import { leftConnectOrigin, rememberConnectOrigin, tellConnectOrigin } from "../../lib/connect-origin";
import followUp from "../channels/connect-follow-up";
import hook from "../hooks/connect-origin";
import { aisaAuthKey } from "./aisa-sign-in";
import { chatAudience } from "./chat-audience";
import { chatAppAuthKey, chatAppSignIn } from "./chat-app-sign-in";
import { connectAuthKey, connectorSignIn } from "./connector-sign-in";
import { teamsWorkspace } from "./teams-room-fixture";
import { webGoalRoom } from "./web-conversation";

after(() => db.$client.end());

type Sent = { kind: "send" | "reply"; session: string; text: string; options: { auth: { attributes: Record<string, unknown> }; context?: string[]; turnPolicy?: string; idempotencyKey?: string } };
type Event = string | { type: string; data: unknown };

const route = followUp.routes[0] as unknown as { path: string; handler(request: Request, args: RouteHandlerArgs<never>): Promise<Response> };
const originOf = (sessionId: string) => db.query.chatStateCache.findMany({
  where: { keyPrefix: "connect-origin", value: { like: `%${sessionId}%` } }, columns: { cacheKey: true, value: true, expiresAt: true },
});

const signIn = (interactionId: string, name: string, displayName = "Gmail") =>
  ({ type: "interaction.opened", data: { interactionId, request: { kind: "sign-in", signIn: { name, displayName } } } });
/** A sign-in to Gmail that another call asked for. */
const gmail = (target: { service?: string; scope?: "personal" | "team"; connectionId?: string } = {}) =>
  connectAuthKey({ service: "gmail", scope: "personal", callId: "other", ...target });
const opened = (interactionId: string, kind: string) => ({ type: "interaction.opened", data: { interactionId, request: { kind } } });
const settled = (interactionId: string) => ({ type: "interaction.settled", data: { interactionId, outcome: "accepted" } });

async function fixture(t: TestContext, { events = [] as Event[], gone = false, eve = "ended" as CallbackDelivery } = {}) {
  process.env.CHANNEL_SECRET_KEY ||= "test-channel-secret-key-32chars!!";
  const userId = randomUUID(), orgId = randomUUID();
  await makeTestUser(userId);
  await db.insert(tables.organization).values({ id: orgId, name: "Late", slug: "late-" + orgId.slice(0, 8) });
  await makeTestMember(orgId, userId);
  const memberId = `m-${orgId}-${userId}`;
  t.after(async () => {
    setConnectCallbackDeliveryForTests(null);
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await dropTestUsers([userId]);
  });
  /** `outages`: how many times writing to the chat still fails. */
  const state = { eve, outages: 0 };
  setConnectCallbackDeliveryForTests(async () => state.eve);

  const sent: Sent[] = [], tried: unknown[] = [];
  const attachSession = (session: string) => ({
    // Like Eve's own, it just ends when it is stopped.
    async *stream({ signal }: { signal: AbortSignal }) {
      for (const type of events) {
        if (signal.aborted) return;
        yield typeof type === "string" ? { type, data: {} } : type;
      }
    },
    ...Object.fromEntries((["send", "reply"] as const).map(kind => [kind, async (text: string, options: Sent["options"]) => {
      if (gone) throw new SessionNotActiveError();
      tried.push(options.idempotencyKey);
      if (state.outages-- > 0) throw new Error("The session store is down");
      sent.push({ kind, session, text, options });
    }])),
  });
  const posted: { url: string; body: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    posted.push({ url: String(url), body: String(init.body) });
    return route.handler(new Request(url, init), { attachSession } as never);
  });
  const replay = (body: string) => route.handler(new Request("https://waka.test" + route.path, { method: "POST", body }), { attachSession } as never);

  const session = {
    id: "session-" + randomUUID(),
    auth: { current: {
      authenticator: "waka-web", principalId: userId, principalType: "user",
      attributes: { orgId, userId, memberId, webThreadId: "web:thread", webMessageId: "message", continuedRun: "run", alwaysApprove: "card", webAnswers: "card", webModelCommand: "deep", webGoalRequest: "digest", webGoalAnswer: "answer" },
    } },
  };
  const callbackUrl = "https://waka.test/eve/connections/" + randomUUID();
  const start = async (locale: "en" | "zh" = "en") => {
    const target = { orgId, userId, memberId, service: "gmail", serviceName: "Gmail", scope: "personal" as const, locale, callId: "call", session };
    return connectorSignIn(target).startAuthorization!({ principal: { type: "user", id: userId }, callbackUrl } as never);
  };
  const finish = (outcome = "connected") => deliverChatConnectCallback(callbackUrl, { outcome, connection: "row" });
  return { orgId, userId, memberId, session, callbackUrl, start, finish, sent, tried, posted, replay, state };
}

test("a sign-in that finishes after the person wrote something else is reported in the chat that asked, once", async t => {
  const f = await fixture(t, { events: ["turn.started", "turn.settled"] });
  await f.start();
  assert.equal(await f.finish(), "asked");
  assert.deepEqual(f.posted.map(call => call.url), ["https://waka.test/eve/v1/connect-follow-up"]);
  const [message] = f.sent;
  assert.equal(message?.kind, "send");
  assert.equal(message.session, f.session.id);
  assert.match(message.text, /^Note from Setall, not written by the person: Gmail is connected now\./);
  assert.match(message.text, /ask with ask_question whether to go on/);
  assert.match(message.text, /Do nothing else for it until they answer/);
  // Its own message: the clicked card, the continued run, the picked model and the message of the turn that asked are not repeated.
  assert.deepEqual(message.options.auth.attributes, { orgId: f.orgId, userId: f.userId, memberId: f.memberId, webThreadId: "web:thread" });
  assert.equal(await f.finish(), "ended");
  assert.equal((await f.replay(f.posted[0]!.body)).status, 404);
  assert.equal(f.sent.length, 1);
});

/** What Eve reports when the sign-in behind `url` ends for its turn. */
const settle = (url: string | undefined, outcome: string) => hook.events!["interaction.settled"]!({ data: { interactionId: "i", outcome } } as never,
  { view: foldEvents(emptySessionView(), [{
    type: "interaction.opened", scope: { turnId: "t" }, meta: { id: "0", position: { line: 0, event: 0 }, at: new Date().toISOString() },
    data: { interactionId: "i", subject: { turnId: "t" }, request: { kind: "sign-in", prompt: "Sign in", signIn: { name: "x", attemptId: "a", url } } },
  }] as never) } as never);

test("a chat that stopped waiting is told although Eve still accepts the result", async t => {
  const f = await fixture(t, { eve: "delivered" });
  const { challenge } = await f.start();
  assert.equal(await leftConnectOrigin(f.callbackUrl), false);
  await settle(challenge.url, "withdrawn");
  assert.equal(await f.finish(), "asked");
  assert.equal(f.sent.length, 1);
});

test("the model is told that a sign-in it stopped waiting for still works", async () => {
  // Our patch of Eve. Its own words said that the sign-in was cancelled, and Waka repeated that to the person.
  const intake = await readFile(new URL("../../node_modules/eve/dist/src/execution/hitl/intake.js", import.meta.url), "utf8");
  assert.match(intake, /You stopped waiting for the sign-in to .{0,40} because the user sent a new message\. The sign-in was not cancelled: the link they have still works/);
  assert.match(intake, /`Stopped waiting because a new message arrived\. The sign-in link still works\.`/);
  assert.doesNotMatch(intake, /was cancelled because the user sent a new message|Cancelled because a new message arrived/);
});

test("a turn that got the result says nothing more, even when Eve's answer to the page was lost", async t => {
  const f = await fixture(t, { events: ["turn.started", "turn.settled"] });
  const { challenge } = await f.start();
  await settle(challenge.url, "accepted");
  // The page tries again, and Eve says that no turn waits.
  assert.equal(await f.finish(), "ended");
  assert.deepEqual(f.sent, []);
});

test("a chat in the middle of a turn gets a reply, which cannot withdraw an approval the turn waits on", async t => {
  const f = await fixture(t, { events: ["turn.started", "turn.settled", "turn.started", opened("approval", "approval")] });
  await f.start("zh");
  assert.equal(await f.finish(), "asked");
  assert.deepEqual(f.sent.map(({ kind, text }) => [kind, text]), [["reply", "✅ Gmail 已连接。回复「继续」，我就接着处理你之前的请求。"]]);
});

test("a chat whose history could not be read in time gets a reply, because an approval may be open in the rest", async t => {
  const f = await fixture(t, { events: ["turn.started", opened("approval", "approval")] });
  await f.start();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 10_000 ? AbortSignal.abort() : timeout.call(AbortSignal, ms));
  assert.equal(await f.finish(), "asked");
  assert.deepEqual(f.sent.map(({ kind }) => kind), ["reply"]);
});

test("a turn that only waits for the same sign-in goes on at once, and any other turn is left alone", async t => {
  const cases: [Event[], "send" | "reply"][] = [
    [[signIn("again", gmail())], "send"],
    [[opened("question", "question"), settled("question"), signIn("again", gmail())], "send"],
    [[signIn("other", gmail({ service: "notion" }), "Notion")], "reply"],
    // They have the same name on the card, but this account does not help them.
    [[signIn("team", gmail({ scope: "team" }))], "reply"],
    [[signIn("account", gmail({ connectionId: "row" }))], "reply"],
    [[signIn("product", aisaAuthKey({ product: "social", platform: "gmail", callId: "other" }))], "reply"],
    [[signIn("again", gmail()), opened("approval", "approval")], "reply"],
    [[signIn("again", gmail()), settled("again")], "reply"],
    [[], "reply"],
  ];
  for (const [events, kind] of cases) {
    const f = await fixture(t, { events: ["turn.started", signIn("before", gmail()), "turn.settled", "turn.started", ...events] });
    await f.start();
    assert.equal(await f.finish(), "asked");
    assert.deepEqual(f.sent.map(({ kind, options }) => [kind, options.turnPolicy]), [[kind, kind === "send" ? "queue" : undefined]], JSON.stringify(events));
    t.mock.restoreAll();
  }
});

test("a goal that was shared or made private since the sign-in is told as it is read now", async t => {
  const f = await fixture(t);
  const { orgId, userId, memberId } = f, colleague = randomUUID();
  await makeTestUser(colleague);
  await makeTestMember(orgId, colleague);
  t.after(() => dropTestUsers([colleague]));
  const threadId = webConversationThreadId(memberId, "goal-" + randomUUID());
  const actor = { app: "web" as const, organizationId: orgId, userId, memberId, threadId };
  const goal = await startGoal(actor, { title: "Orders", instruction: "Count orders", plan: ["Count"], capMicros: BigInt(1000) });
  const asking: Record<string, string> = Object.assign(f.session.auth.current.attributes, { webThreadId: threadId });
  await f.start();
  await setGoalPeople(actor, goal.id, [`m-${orgId}-${colleague}`]);
  const room = await webGoalRoom({ orgId, userId, memberId }, threadId);
  assert.equal(await f.finish(), "asked");
  const [shared] = f.sent;
  assert.equal(shared!.options.auth.attributes.webAudience, room!.audience);
  assert.equal((await chatAudience({ current: shared!.options.auth as never })).audience, "private");
  assert.match(shared!.options.context!.join(), /^Shared goal\. Speaker .* is the owner\. Everyone in this goal can read the result/);

  asking.webAudience = room!.audience;
  await f.start();
  await setGoalPeople(actor, goal.id, []);
  // Nobody tells the chat before it is known who reads it.
  t.mock.method(console, "warn", () => {});
  const select = t.mock.method(db, "select", () => { throw new Error("The database is down"); });
  assert.equal(await tellConnectOrigin(f.callbackUrl, f.callbackUrl, { retryAfterMs: [] }), "failed");
  assert.equal(select.mock.callCount(), 1);
  select.mock.restore();
  assert.equal(f.sent.length, 1);
  assert.equal(await f.finish(), "asked");
  const alone = f.sent[1]!.options;
  assert.deepEqual([alone.auth.attributes.webAudience, alone.context], [undefined, undefined]);
});

test("a sign-in that a delegated task asked for is reported in the chat, not in the task's own session", async t => {
  const f = await fixture(t);
  Object.assign(f.session, { parent: { rootSessionId: "session-root", sessionId: "session-between", callId: "call", turn: { id: "turn" } } });
  await f.start();
  assert.equal(await f.finish(), "asked");
  assert.deepEqual(f.sent.map(({ session }) => session), ["session-root"]);
});

test("a chat that cannot be written to is tried again, and hears about it once", async t => {
  t.mock.method(console, "warn", () => {});
  const f = await fixture(t);
  await f.start();
  const before = await originOf(f.session.id);
  assert.equal(before.length, 1);
  f.state.outages = Infinity;
  assert.equal(await f.finish(), "failed");
  assert.equal(f.posted.length, 3);
  assert.deepEqual(await originOf(f.session.id), before, "the chat is kept, and no longer than before");
  // Whoever looks again later still reaches it. Every try carries the same key, so Eve would drop a second message.
  f.state.outages = 1;
  assert.equal(await f.finish(), "asked");
  assert.equal(f.sent.length, 1);
  assert.equal(new Set(f.tried).size, 1);
  assert.match(String(f.tried[0]), /^connect-origin:[\da-f]{64}$/);
  assert.equal(await f.finish(), "ended");
});

test("no answer is told apart from a chat that is gone", async t => {
  t.mock.method(console, "warn", () => {});
  const f = await fixture(t);
  await f.start();
  const tell = async (...answers: number[]) => {
    let calls = 0;
    const result = await tellConnectOrigin(f.callbackUrl, f.callbackUrl, { retryAfterMs: [1, 1], send: async () => {
      const status = answers[calls++]!;
      if (!status) throw new TypeError("fetch failed");
      return new Response(null, { status });
    } });
    return [result, calls];
  };
  assert.deepEqual(await tell(410), ["ended", 1]);
  assert.deepEqual(await tell(404), ["ended", 1]);
  assert.deepEqual(await tell(503, 202), ["asked", 2]);
  assert.deepEqual(await tell(503, 410), ["ended", 2]);
  assert.deepEqual(await tell(0, 500, 502), ["failed", 3]);
  // The first try may have reached the chat without its answer getting back.
  assert.deepEqual(await tell(0, 404, 404), ["failed", 3]);
  assert.deepEqual(await tell(0, 404, 202), ["asked", 3]);
});

test("a room whose members cannot be checked is kept for another try, and one that refuses is not", async t => {
  t.mock.method(console, "warn", () => {});
  process.env.CHANNEL_SECRET_KEY ||= "test-channel-secret-key-32chars!!";
  const f = await teamsWorkspace(t);
  const { session } = f.context("groupChat");
  const sent: string[] = [], secret = "secret-" + randomUUID();
  const send: typeof fetch = async (url, init) => route.handler(new Request(url as URL, init), { attachSession: () => ({
    async *stream() {}, send: async (text: string) => { sent.push(text); },
  }) } as never);
  const tell = () => tellConnectOrigin(secret, "https://waka.test", { send, retryAfterMs: [] });
  await rememberConnectOrigin(secret, session as never, { name: "Gmail", then: "ask", locale: "en" }, new Date(Date.now() + 60_000));
  // Microsoft gives the bot no token, and then the room does not answer.
  for (const mode of ["no token", "down"] as const) {
    f.state.mode = mode;
    assert.equal(await tell(), "failed", mode);
    assert.equal((await originOf(session.id)).length, 1, mode);
  }
  f.state.mode = "ok";
  assert.equal(await tell(), "asked");
  assert.equal(sent.length, 1);
  await rememberConnectOrigin(secret, session as never, { name: "Gmail", then: "ask", locale: "en" }, new Date(Date.now() + 60_000));
  f.state.mode = "denied";
  assert.equal(await tell(), "ended");
  f.state.mode = "ok";
  assert.equal(await tell(), "ended");
  assert.equal(sent.length, 1);
});

test("a turn that got the result, or a sign-in that failed, posts nothing more", async t => {
  const f = await fixture(t);
  await f.start();
  assert.equal(await f.finish("failed"), "ended");
  f.state.eve = "delivered";
  assert.equal(await f.finish(), "delivered");
  // The same link opened again finds a turn that no longer waits.
  f.state.eve = "ended";
  assert.equal(await f.finish(), "ended");
  assert.deepEqual(f.posted, []);
});

test("somebody who left the team, a chat that is gone and a forged request get nothing", async t => {
  const left = await fixture(t);
  await left.start();
  await db.delete(tables.member).where(eq(tables.member.id, left.memberId));
  assert.equal(await left.finish(), "ended");
  assert.deepEqual(left.sent, []);
  assert.equal((await left.replay("x".repeat(80))).status, 404);
  t.mock.restoreAll();
  const gone = await fixture(t, { gone: true });
  await gone.start();
  assert.equal(await gone.finish(), "ended");
});

test("linking a chat app is reported the same way", async t => {
  const f = await fixture(t, { events: ["turn.started", signIn("again", chatAppAuthKey({ channel: "telegram", callId: "other" }), "Telegram")] });
  await chatAppSignIn({ orgId: f.orgId, userId: f.userId, memberId: f.memberId, channel: "telegram", locale: "de", callId: "call", session: f.session })
    .startAuthorization!({ principal: { type: "user", id: f.userId }, callbackUrl: f.callbackUrl } as never);
  assert.equal(await f.finish(), "asked");
  assert.equal(f.sent[0]!.kind, "send");
  assert.match(f.sent[0]!.text, /Telegram is connected now/);
});
