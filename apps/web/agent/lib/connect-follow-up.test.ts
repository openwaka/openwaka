import { db, tables } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import { emptySessionView, foldEvents } from "eve/events";
import { SessionNotActiveError } from "eve/sessions";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { deliverChatConnectCallback, setConnectCallbackDeliveryForTests } from "../../lib/chat-connect-callback";
import type { CallbackDelivery } from "../../lib/connect-link";
import { leftConnectOrigin, rememberConnectOrigin, tellConnectOrigin } from "../../lib/connect-origin";
import followUp from "../channels/connect-follow-up";
import hook from "../hooks/connect-origin";
import { chatAppSignIn } from "./chat-app-sign-in";
import { connectorSignIn } from "./connector-sign-in";
import { teamsWorkspace } from "./teams-room-fixture";

after(() => db.$client.end());

type Sent = { kind: "send" | "reply"; session: string; text: string; options: { auth: { attributes: Record<string, unknown> }; turnPolicy?: string; idempotencyKey?: string } };
type Event = string | { type: string; data: unknown };

const route = followUp.routes[0] as unknown as { path: string; handler(request: Request, args: RouteHandlerArgs<never>): Promise<Response> };
const originOf = (sessionId: string) => db.query.chatStateCache.findMany({
  where: { keyPrefix: "connect-origin", value: { like: `%${sessionId}%` } }, columns: { cacheKey: true, value: true, expiresAt: true },
});

const signIn = (interactionId: string, displayName: string) =>
  ({ type: "interaction.opened", data: { interactionId, request: { kind: "sign-in", signIn: { displayName } } } });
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
    async *stream() { for (const type of events) yield typeof type === "string" ? { type, data: {} } : type; },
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
      attributes: { orgId, userId, memberId, webThreadId: "web:thread", webMessageId: "message", continuedRun: "run", alwaysApprove: "card", webAnswers: "card" },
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
  assert.match(message.text, /^Note from Waka, not written by the person: Gmail is connected now\./);
  assert.match(message.text, /ask with ask_question whether to go on/);
  assert.match(message.text, /Do nothing else for it until they answer/);
  // Its own message: the clicked card, the continued run and the message of the turn that asked are not repeated.
  assert.deepEqual(message.options.auth.attributes, { orgId: f.orgId, userId: f.userId, memberId: f.memberId, webThreadId: "web:thread" });
  assert.equal(await f.finish(), "ended");
  assert.equal((await f.replay(f.posted[0]!.body)).status, 404);
  assert.equal(f.sent.length, 1);
});

test("a chat that stopped waiting is told although Eve still accepts the result", async t => {
  const f = await fixture(t, { eve: "delivered" });
  const { challenge } = await f.start();
  const settle = (outcome: string) => hook.events!["interaction.settled"]!({ data: { interactionId: "i", outcome } } as never,
    { view: foldEvents(emptySessionView(), [{
      type: "interaction.opened", scope: { turnId: "t" }, meta: { id: "0", position: { line: 0, event: 0 }, at: new Date().toISOString() },
      data: { interactionId: "i", subject: { turnId: "t" }, request: { kind: "sign-in", prompt: "Sign in", signIn: { name: "x", attemptId: "a", url: challenge.url } } },
    }] as never) } as never);
  await settle("accepted");
  assert.equal(await leftConnectOrigin(f.callbackUrl), false);
  await settle("withdrawn");
  assert.equal(await f.finish(), "asked");
  assert.equal(f.sent.length, 1);
});

test("a chat in the middle of a turn gets a reply, which cannot withdraw an approval the turn waits on", async t => {
  const f = await fixture(t, { events: ["turn.started", "turn.settled", "turn.started", opened("approval", "approval")] });
  await f.start("zh");
  assert.equal(await f.finish(), "asked");
  assert.deepEqual(f.sent.map(({ kind, text }) => [kind, text]), [["reply", "✅ Gmail 已连接。回复「继续」，我就接着处理你之前的请求。"]]);
});

test("a turn that only waits for a sign-in to the same service goes on at once, and any other turn is left alone", async t => {
  const cases: [Event[], "send" | "reply"][] = [
    [[signIn("again", "Gmail")], "send"],
    [[opened("question", "question"), settled("question"), signIn("again", "Gmail")], "send"],
    [[signIn("other", "Notion")], "reply"],
    [[signIn("again", "Gmail"), opened("approval", "approval")], "reply"],
    [[signIn("again", "Gmail"), settled("again")], "reply"],
    [[], "reply"],
  ];
  for (const [events, kind] of cases) {
    const f = await fixture(t, { events: ["turn.started", signIn("before", "Gmail"), "turn.settled", "turn.started", ...events] });
    await f.start();
    assert.equal(await f.finish(), "asked");
    assert.deepEqual(f.sent.map(({ kind, options }) => [kind, options.turnPolicy]), [[kind, kind === "send" ? "queue" : undefined]], JSON.stringify(events));
    t.mock.restoreAll();
  }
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
  f.state.mode = "down";
  assert.equal(await tell(), "failed");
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
  const f = await fixture(t);
  await chatAppSignIn({ orgId: f.orgId, userId: f.userId, memberId: f.memberId, channel: "telegram", locale: "de", callId: "call", session: f.session })
    .startAuthorization!({ principal: { type: "user", id: f.userId }, callbackUrl: f.callbackUrl } as never);
  assert.equal(await f.finish(), "asked");
  assert.match(f.sent[0]!.text, /Telegram is connected now/);
});
