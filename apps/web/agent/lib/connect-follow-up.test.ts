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
import { leftConnectOrigin } from "../../lib/connect-origin";
import followUp from "../channels/connect-follow-up";
import hook from "../hooks/connect-origin";
import { chatAppSignIn } from "./chat-app-sign-in";
import { connectorSignIn } from "./connector-sign-in";

after(() => db.$client.end());

type Sent = { kind: "send" | "reply"; session: string; text: string; options: { auth: { attributes: Record<string, unknown> }; turnPolicy?: string } };

async function fixture(t: TestContext, { events = [] as string[], gone = false, eve = "ended" as CallbackDelivery } = {}) {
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
  const state = { eve };
  setConnectCallbackDeliveryForTests(async () => state.eve);

  const sent: Sent[] = [];
  const attachSession = (session: string) => ({
    async *stream() { for (const type of events) yield { type, data: {} }; },
    ...Object.fromEntries((["send", "reply"] as const).map(kind => [kind, async (text: string, options: Sent["options"]) => {
      if (gone) throw new SessionNotActiveError();
      sent.push({ kind, session, text, options });
    }])),
  });
  const route = followUp.routes[0] as unknown as { path: string; handler(request: Request, args: RouteHandlerArgs<never>): Promise<Response> };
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
  return { orgId, userId, memberId, session, callbackUrl, start, finish, sent, posted, replay, state };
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
  const f = await fixture(t, { events: ["turn.started", "turn.settled", "turn.started", "interaction.opened"] });
  await f.start("zh");
  assert.equal(await f.finish(), "asked");
  assert.deepEqual(f.sent.map(({ kind, text }) => [kind, text]), [["reply", "✅ Gmail 已连接。回复「继续」，我就接着处理你之前的请求。"]]);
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
