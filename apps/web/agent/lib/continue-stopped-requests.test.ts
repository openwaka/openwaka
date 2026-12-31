import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, goalSpend, setGoalPeople, startGoal, tables, webConversationThreadId } from "@waka/db";
import { makeTestOrg, dropTestOrgs } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import { slackModelTurn } from "eve/channels/slack";
import { sessions } from "eve/server";
import { SessionNotActiveError, type SessionStreamOptions } from "eve/sessions";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { captureEvents } from "../../lib/event-log-fixture";
import { clearSlackThreadCache, muteSlackThread, recordSlackInboundEvent } from "./slack-thread-cache";
import { stoppedRequestFixture } from "./stopped-request-fixture";
import { chargeAnchorId, recordTurnCharge } from "./turn-credits";
import { sharedWebContext, webGoalRoom } from "./web-conversation";

after(() => db.$client.end());

const LOW = 500_000, FUNDED = 1_000_000;
const cache = tables.chatStateCache;

async function fixture(t: TestContext) {
  captureEvents(t);
  const warnings = t.mock.method(console, "warn", () => {});
  const f = await stoppedRequestFixture(t);
  /** The same row, some time later. */
  const later = (key: string, minutes: number) => db.execute(sql`UPDATE chat_state_cache SET
    value = (value::jsonb || jsonb_build_object('startedAt', (now() - ${minutes + " minutes"}::interval)::text))::text WHERE cache_key = ${key}`);
  const stop = async (chat: ReturnType<typeof f.chat>, text = "Send the report " + randomUUID()) => {
    await f.fund(0);
    assert.ok((await chat.start(text)).cancelled);
    assert.equal((await chat.row())?.state, "waiting");
  };
  return { ...f, stop, later, warnings };
}

/** Eve's server reader ends normally on abort, leaving the events it already returned. */
function interruptHistory(t: TestContext, sessionId: string, after: (type: string, line: number) => boolean) {
  const attach = sessions.attach, deadline = new AbortController(), timeout = AbortSignal.timeout;
  const timer = t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 10_000 ? deadline.signal : timeout(ms));
  const read = t.mock.method(sessions, "attach", (id: string) => id !== sessionId ? attach(id) : { async *stream(options: SessionStreamOptions) {
    for await (const event of attach(id).stream(options)) {
      yield event;
      if (after(event.type, event.meta.position.line)) {
        deadline.abort();
        return;
      }
    }
  } });
  return () => {
    read.mock.restore();
    timer.mock.restore();
  };
}

test("a top-up reaches the cancelled turn in an old web chat even when replaying from the beginning times out", async (t) => {
  const f = await fixture(t), web = f.chat(f.auth.web()), slack = f.chat(f.auth.slack());
  web.earlier(95);
  await f.stop(web, "Send the report");
  await f.stop(slack, "Book a room");
  await f.fund(FUNDED);

  // Replaying from the beginning hits the deadline inside a previous turn.
  const restore = interruptHistory(t, web.id, (type, line) => type === "delivery.consumed" && line === 100);
  await f.sweep();
  assert.deepEqual(f.lines.map(({ text }) => text), ["Credits arrived, I am continuing “Send the report”."]);
  restore();
  await web.line();
  await web.settle(await web.work());
  await f.sweep();
  assert.deepEqual(f.lines.map(({ sessionId }) => sessionId), [web.id, slack.id]);
});

test("a failed or aborted history read never clears a queued message and logs only the channel and reason", async t => {
  const f = await fixture(t), web = f.chat(f.auth.web());
  await f.stop(web);
  await web.put(["delivery.admitted", { deliveryId: "next" }]);
  await f.fund(FUNDED);
  const failed = t.mock.method(sessions, "attach", () => { throw new Error("Private history of " + web.id); });
  await f.sweep();
  failed.mock.restore();
  const restore = interruptHistory(t, web.id, type => type === "turn.settled");
  await f.sweep();
  restore();
  await f.sweep();
  assert.deepEqual(f.lines, []);
  assert.equal((await web.row())?.state, "waiting");
  assert.deepEqual(f.warnings.mock.calls.map(call => call.arguments), ["history_unavailable", "history_timeout", "queued"]
    .map(reason => ["Stopped request deferred", { channel: "web", reason }]));
  await web.put(["delivery.settled", { deliveryId: "next", outcome: "cancelled" }]);
  await f.sweep();
  assert.equal(f.lines.length, 1);
});

test("a delivery already queued at the stop still blocks continuation", async t => {
  const f = await fixture(t), web = f.chat(f.auth.web());
  await web.put(["delivery.admitted", { deliveryId: "earlier" }]);
  await f.stop(web);
  await f.fund(FUNDED);
  await f.sweep();
  assert.deepEqual(f.lines, []);
  assert.equal((await web.row())?.state, "waiting");
  await web.put(["delivery.settled", { deliveryId: "earlier", outcome: "cancelled" }]);
  await f.sweep();
  assert.equal(f.lines.length, 1);
});

test("one request at a time continues once the team has more than half a dollar", async (t) => {
  const f = await fixture(t);
  const web = f.chat(f.auth.web()), phone = f.chat(f.auth.phone()), slack = f.chat(f.auth.slack());
  await f.stop(web, "Send the report");
  await f.stop(phone, "Plan the trip");
  await f.stop(slack, "Book a room");
  await f.fund(LOW);
  await f.sweep();
  assert.equal(f.lines.length, 0);

  await f.fund(FUNDED);
  await Promise.all([f.sweep(), f.sweep()]);
  assert.deepEqual(f.lines.map(({ sessionId, text }) => [sessionId, text]), [[web.id, "Credits arrived, I am continuing “Send the report”."]], "two sweeps, one line");
  await f.sweep();
  assert.equal(f.lines.length, 1);
  await web.line();
  assert.equal(web.continued.length, 1);
  assert.match(web.continued[0]!.prompt, /Request 1: .*Send the report/);
  const work = await web.work();
  assert.equal(work.cancelled, false);
  assert.equal((await web.row())?.runTurnId, work.turnId);
  await f.sweep();
  assert.equal(f.lines.length, 1, "the first one is still at work");
  await web.settle(work);
  assert.equal(await web.row(), null);
  assert.equal(web.continued.length, 0);

  await f.sweep();
  assert.equal(f.lines.at(-1)?.sessionId, phone.id);
  await phone.line();
  const paused = await phone.work();
  await phone.put(["turn.paused", { turnId: paused.turnId }]);
  assert.equal(await phone.row(), null, "an answer can take long");
  await f.sweep();
  assert.equal(f.lines.at(-1)?.sessionId, slack.id);
});

test("the first work of a goal still counts for its cap when it goes on after credits returned", async (t) => {
  const f = await fixture(t), threadId = webConversationThreadId(f.memberId, "goal-" + randomUUID());
  const owner = f.auth.web(f, { webThreadId: threadId }), goalChat = f.chat(owner);
  await f.fund(FUNDED);
  const first = await goalChat.start("Count my orders");
  const charge = (turnId: string, costMicrosUsd: number) => recordTurnCharge({ auth: { current: owner }, sessionId: goalChat.id, turnId, chargeId: "model:" + costMicrosUsd, costMicrosUsd, markup: "1" });
  await charge(first.turnId, 100);
  const goal = await startGoal({ app: "web", organizationId: f.orgId, userId: f.userId, memberId: f.memberId, threadId },
    { title: "Orders", instruction: "Count", plan: ["Count"], capMicros: BigInt(1_000_000), turn: chargeAnchorId({ current: owner }, goalChat.id, first.turnId)! });
  await charge(first.turnId, 200);
  await goalChat.runDry(first);
  await f.fund(FUNDED);
  await f.sweep();
  assert.deepEqual(f.lines, [], "the stopped turn has not settled yet");
  await goalChat.settle(first, "cancelled");
  await f.sweep();
  await goalChat.line();
  const work = await goalChat.work();
  assert.equal(work.cancelled, false);
  await charge(work.turnId, 400);
  await goalChat.settle(work);
  await charge((await goalChat.say("Thanks")).turnId, 800);
  process.env.WAKA_CREDIT_MARKUP = "1";
  assert.equal(await goalSpend(f.orgId, goal.id), BigInt(600));
});

test("several requests of one conversation continue together, each language has its line, and a file has no title", async (t) => {
  const f = await fixture(t);
  const web = f.chat(f.auth.web());
  await f.stop(web, "Send the report");
  await f.stop(web, "Book a room");
  await db.update(tables.user).set({ locale: "de" }).where(eq(tables.user.id, f.userId));
  await f.fund(FUNDED);
  await f.sweep();
  assert.equal(f.lines[0]?.text, "Das Guthaben ist da. Ich mache mit „Book a room“ und einer weiteren Anfrage aus dieser Unterhaltung weiter.");
  await web.line();
  assert.match(web.continued[0]!.prompt, /Request 1: .*Send the report[\s\S]*Request 2: .*Book a room/);
  await web.settle(await web.work());

  await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, f.userId));
  const phone = f.chat(f.auth.phone());
  await f.fund(0);
  await phone.start([{ kind: "file", mediaType: "image/png", data: "x" }] as never);
  await f.fund(FUNDED);
  await f.sweep();
  assert.equal(f.lines[1]?.text, "积分到账了，我继续处理「你的请求」。");
});

test("a conversation that is busy or waits for a colleague's approval is left alone while the team's next request starts", async (t) => {
  const f = await fixture(t), other = await f.colleague();
  const slack = f.chat(f.auth.slack()), web = f.chat(f.auth.web());
  await f.stop(slack);
  await f.fund(FUNDED);
  const theirs = await slack.start("Pay the invoice", { auth: { ...f.auth.slack(), principalId: other.userId, attributes: { ...f.auth.slack().attributes, ...other } } });
  await slack.put(["call.requested", { callId: "pay", capability: { kind: "tool", name: "pay" }, owner: { turnId: theirs.turnId } }],
    ["interaction.opened", { interactionId: "approval", subject: { callId: "pay" }, request: { kind: "approval", prompt: "Pay?", options: [] } }]);
  const row = await slack.row(), expiresAt = new Date(Date.now() + 60_000);
  const at = new Date(expiresAt.getTime() - 24 * 3_600_000).toISOString();
  await db.update(cache).set({ value: sql`(${cache.value}::jsonb || ${JSON.stringify({ at })}::jsonb)::text`, expiresAt, updatedAt: new Date(at) })
    .where(eq(cache.cacheKey, row!.key));
  await f.fund(0);
  await web.start("Send the report");
  await f.fund(FUNDED);
  await f.sweep();
  assert.deepEqual(f.lines.map(({ sessionId }) => sessionId), [web.id]);
  assert.equal((await slack.row())?.state, "waiting");
  const [stored] = await db.select().from(cache).where(eq(cache.cacheKey, row!.key));
  assert.deepEqual(stored?.expiresAt, expiresAt, "an attempt does not make it wait longer");
  assert.equal(slack.cancelled.length, 1, "nothing touched the turn that waits");
  assert.deepEqual(f.warnings.mock.calls.at(-1)?.arguments, ["Stopped request deferred", { channel: "slack", reason: "active_turn" }]);
});

test("a request is dropped without a word when its person or room is no longer allowed", async (t) => {
  const f = await fixture(t);
  const [connection] = await db.select().from(tables.slackConnection).where(eq(tables.slackConnection.organizationId, f.orgId));
  const other = await makeTestOrg();
  t.after(() => dropTestOrgs([other]));
  const email = (value: string) => db.update(tables.user).set({ email: value }).where(eq(tables.user.id, f.userId));
  const cases: [string, () => ReturnType<typeof f.chat>, () => unknown, () => unknown][] = [
    ["expired", () => f.chat(f.auth.web()), () => db.execute(sql`UPDATE chat_state_cache SET expires_at = now() - interval '1 second' WHERE key_prefix = 'openwaka:stopped-request' AND value::jsonb ->> 'orgId' = ${f.orgId}`), () => {}],
    ["phone unlinked", () => f.chat(f.auth.phone()), () => db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, f.memberId)), () => {}],
    ["Slack account linked elsewhere", () => f.chat(f.auth.slack()), () => email(randomUUID() + "@example.test"), () => email(f.userId + "@example.test")],
    ["external", () => f.chat(f.auth.slack("CPRIVATE")), () => { f.room.external = true; }, () => { f.room.external = false; }],
    ["archived", () => f.chat(f.auth.slack("CPRIVATE")), () => { f.room.archived = true; }, () => { f.room.archived = false; }],
    ["Setall left the public channel", () => f.chat(f.auth.slack()), () => { f.room.joined = false; }, () => { f.room.joined = true; }],
    ["muted", () => f.chat(f.auth.slack()), () => muteSlackThread(connection!.id, "CPUBLIC", "123.456", String(Date.now() / 1000)),
      () => db.delete(cache).where(sql`${cache.cacheKey} LIKE ${connection!.id + "%"}`)],
    ["a guest joined the Teams chat", () => f.chat(f.auth.teams("groupChat")), () => { f.state.mode = "guest"; }, () => { f.state.mode = "ok"; }],
    ["left the Teams chat", () => f.chat(f.auth.teams("groupChat")), () => { f.state.gone = true; }, () => { f.state.gone = false; }],
    ["Slack workspace moved", () => f.chat(f.auth.slack()), () => db.update(tables.slackConnection).set({ organizationId: other }).where(eq(tables.slackConnection.id, connection!.id)),
      () => db.update(tables.slackConnection).set({ organizationId: f.orgId }).where(eq(tables.slackConnection.id, connection!.id))],
    ["left the team", () => f.chat(f.auth.web()), () => db.delete(tables.member).where(eq(tables.member.id, f.memberId)), () => {}],
  ];
  for (const [name, open, change, undo] of cases) {
    const chat = open();
    await f.stop(chat);
    await change();
    await f.fund(FUNDED);
    await f.sweep();
    assert.deepEqual(f.lines, [], name);
    assert.equal(await f.count(), 0, name);
    await undo();
  }
});

test("a Slack request whose message was deleted is not continued and not posted again", async (t) => {
  const f = await fixture(t);
  const [connection] = await db.select().from(tables.slackConnection).where(eq(tables.slackConnection.organizationId, f.orgId));
  t.after(() => clearSlackThreadCache(connection!.id));
  const root = "123.456", second = "123.457", channel = "CPUBLIC";
  const event = (data: object) => recordSlackInboundEvent(connection!, { type: "event_callback", event: { type: "message", channel, ...data } });
  const mention = async (ts: string, text: string) => {
    await event({ type: "app_mention", ts, thread_ts: root, user: "USENDER", text });
    return slackModelTurn({ isMentioned: true, message: { author: { userId: "USENDER" }, channelId: channel, threadTs: root, ts, text } }).message;
  };
  const slack = f.chat(f.auth.slack());
  await f.stop(slack, await mention(root, "Log in with hunter2"));
  await f.stop(slack, await mention(second, "Send the report"));
  // Slack keeps the first message of a thread with replies, without its text.
  await event({ subtype: "message_changed", event_ts: "124.0", message: { subtype: "tombstone", ts: root, thread_ts: root, text: "This message was deleted." } });
  await f.fund(FUNDED);
  await f.sweep();
  assert.deepEqual(f.lines.map(({ text }) => text), ["Credits arrived, I am continuing “Send the report”."]);
  await slack.line();
  assert.doesNotMatch(slack.continued[0]!.prompt, /hunter2/);
  await slack.settle(await slack.work());

  await f.stop(slack, await mention(second, "Send the report"));
  await event({ subtype: "message_deleted", deleted_ts: second, previous_message: { ts: second, thread_ts: root } });
  await f.fund(FUNDED);
  await f.sweep();
  assert.equal(f.lines.length, 1);
  assert.equal(await slack.row(), null);
});

test("the work names its person, and a shared goal also says who reads along", async (t) => {
  const f = await fixture(t), other = await f.colleague();
  await db.update(tables.user).set({ name: "Ana" }).where(eq(tables.user.id, f.userId));
  const threadId = webConversationThreadId(f.memberId, "goal-" + randomUUID());
  const owner = { app: "web" as const, organizationId: f.orgId, userId: f.userId, memberId: f.memberId, threadId };
  const goal = await startGoal(owner, { title: "Orders", instruction: "Count orders", plan: ["Count"], capMicros: BigInt(1000) });
  await setGoalPeople(owner, goal.id, [other.memberId]);
  const room = (await webGoalRoom(other, threadId))!;
  const shared = f.chat(f.auth.web({ ...f, ...other }, { webThreadId: threadId, webAudience: room.audience, webParticipant: "true" }));
  const slack = f.chat(f.auth.slack());
  for (const [chat, name, context] of [[shared, "Colleague", [sharedWebContext(room, "Colleague")]], [slack, "Ana", undefined]] as const) {
    await f.fund(0);
    assert.ok((await chat.start("Send the report " + name)).cancelled);
    await f.fund(FUNDED);
    await f.sweep();
    await chat.line();
    const [work] = chat.continued;
    assert.ok(work!.prompt.startsWith(`Credits are back. This message comes from Setall, not from "${name}",`), work!.prompt);
    assert.deepEqual(work!.context, context);
    await chat.settle(await chat.work());
  }
});

test("other readers than at the stop get one neutral line, and a check without an answer is tried again", async (t) => {
  const f = await fixture(t);
  for (const [auth, change] of [
    [f.auth.slack("CPRIVATE"), () => { f.room.members = ["UBOT", "ULISTENER", "UOTHER"]; }], [f.auth.teams("groupChat"), () => { f.state.alone = true; }],
  ] as const) {
    const chat = f.chat(auth);
    await f.stop(chat);
    await change();
    await f.fund(FUNDED);
    await f.sweep();
    assert.equal(f.lines.at(-1)?.text, "Credits are back. The people in this conversation have changed, so ask me again if you still want this.");
    assert.equal(await chat.row(), null);
    await chat.line();
    assert.equal(chat.continued.length, 0, "it is a last word");
  }
  const { fetch } = globalThis;
  const offline = async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).includes("smba.trafficmanager.net")) throw new TypeError("fetch failed");
    return fetch(input, init);
  };
  for (const [auth, silent, back] of [
    [f.auth.slack("CPRIVATE"), () => { f.room.unavailable = "ratelimited"; }, () => { f.room.unavailable = false; }],
    [f.auth.teams("groupChat"), () => { globalThis.fetch = offline; }, () => { globalThis.fetch = fetch; }],
  ] as const) {
    const said = f.lines.length, chat = f.chat(auth);
    await f.stop(chat);
    await f.fund(FUNDED);
    silent();
    await f.sweep();
    assert.equal((await chat.row())?.state, "waiting");
    assert.equal(f.lines.length, said);
    back();
    await f.sweep();
    assert.equal(f.lines.length, said + 1);
    await chat.line();
    await chat.settle(await chat.work());
  }
});

test("a line that may have arrived is never sent again", async (t) => {
  const f = await fixture(t);
  const web = f.chat(f.auth.web());
  await f.stop(web);
  await f.fund(FUNDED);
  f.eve.answer = async () => { throw new Error("connection reset"); };
  await f.sweep();
  await f.sweep();
  assert.equal(f.lines.length, 1);
  // It did arrive, so its own turn starts the work.
  await web.line();
  assert.equal(web.continued.length, 1);
  await web.settle(await web.work());

  // It did not. After half an hour the person is asked to try again, once.
  await f.stop(web);
  await f.fund(FUNDED);
  await f.sweep();
  assert.equal(f.lines.length, 2);
  await f.later((await web.row())!.key, 29);
  await f.sweep();
  assert.equal(f.lines.length, 2);
  await f.later((await web.row())!.key, 31);
  await f.sweep();
  await f.sweep();
  assert.deepEqual(f.lines.slice(2).map(({ text }) => text), ["I could not continue. Please ask me again."]);
  assert.equal(await web.row(), null);
});

test("a conversation that ended gives its turn to the team's next request", async (t) => {
  const f = await fixture(t);
  const web = f.chat(f.auth.web()), phone = f.chat(f.auth.phone());
  await f.stop(web);
  await f.stop(phone);
  await f.fund(FUNDED);
  f.eve.answer = async () => {
    f.eve.answer = async () => {};
    throw new SessionNotActiveError();
  };
  await f.sweep();
  assert.deepEqual(f.lines.map(({ sessionId }) => sessionId), [web.id, phone.id]);
  assert.equal(await web.row(), null);
});

test("the work starts only for the person and the readers it was announced to", async (t) => {
  const f = await fixture(t), other = await f.colleague();
  const slack = f.chat(f.auth.slack("CPRIVATE"));
  const theirs = { auth: { ...f.auth.slack("CPRIVATE"), principalId: other.userId, attributes: { ...f.auth.slack("CPRIVATE").attributes, ...other } } };
  await f.stop(slack);
  await f.fund(FUNDED);
  await f.sweep();
  await slack.line();
  slack.continued.pop(); // Eve drops it, because a colleague's message was there first.
  await slack.say("What time is it?", theirs);
  assert.equal(slack.continued.length, 1, "the work follows the colleague's turn");
  const work = await slack.work();
  assert.equal(work.cancelled, false);
  await slack.settle(work);

  await f.stop(slack);
  await f.fund(FUNDED);
  await f.sweep();
  await slack.line();
  f.room.members = ["UBOT", "ULISTENER", "UOTHER"];
  assert.ok((await slack.work()).cancelled, "someone joined after the line");
  await f.sweep();
  assert.equal(f.lines.at(-1)?.text, "I could not continue. Please ask me again.");
  assert.equal(await slack.row(), null);

  await f.stop(slack);
  await f.fund(FUNDED);
  await f.sweep();
  await slack.line();
  const [late] = slack.continued;
  await slack.say("Forget it, what is the weather?");
  assert.equal(slack.continued.length, 1, "their own message replaces it");
  slack.continued.splice(0, 1, late!);
  assert.ok((await slack.work()).cancelled);
  assert.equal(await slack.row(), null);
});

test("credits that run out again end the continuation with the old notice", async (t) => {
  const f = await fixture(t);
  const web = f.chat(f.auth.web()), phone = f.chat(f.auth.phone());
  await f.stop(web);
  await f.stop(phone);
  await f.fund(FUNDED);
  await f.sweep();
  await web.line();
  const work = await web.work();
  await web.runDry(work);
  await web.settle(work, "cancelled");
  assert.equal(await web.row(), null);
  assert.match((await web.notice(work))!, /After a top-up, ask me to continue\./);
  assert.equal((await phone.row())?.state, "waiting", "the others keep waiting");
});

test("a message that joined a continuation does not promise to continue without the older request", async (t) => {
  const f = await fixture(t);
  for (const auth of [f.auth.web(), f.auth.phone(), f.auth.slack()]) {
    const chat = f.chat(auth);
    await f.stop(chat);
    await f.fund(FUNDED);
    await f.sweep();
    await chat.line();
    const work = await chat.work();
    await chat.join(work, "Also add a chart");
    await chat.runDry(work);
    assert.notEqual((await chat.row())?.state, "waiting", auth.authenticator);
    await chat.settle(work, "cancelled");
    assert.equal(await chat.row(), null, auth.authenticator);
    assert.match((await chat.notice(work))!, /After a top-up, ask me to continue\./, auth.authenticator);
  }
});

test("each saved request is counted once, as started or dropped, without its text", async (t) => {
  const f = await fixture(t);
  const events = captureProductEvents(t);
  const next = async (name: string) => {
    for (;;) {
      const event = await events.next();
      if (event.event === name) return ownProperties(event);
    }
  };
  const slack = f.chat(f.auth.slack());
  await f.stop(slack);
  await f.fund(FUNDED);
  await f.sweep();
  await slack.line();
  const joined = await slack.work();
  await slack.join(joined, "Thanks", { auth: f.auth.slack("CPUBLIC", { slackFollow: "true" }) });
  await slack.settle(joined);
  assert.equal((await next("waka_credit_request_continued")).channel, "slack");

  const web = f.chat(f.auth.web());
  await f.stop(web, "Send the secret report");
  await f.fund(FUNDED);
  await f.sweep();
  await web.line();
  await web.settle(await web.work());
  const started = await next("waka_credit_request_continued");
  assert.deepEqual([started.channel, started.outcome, started.reason, started.wait_band], ["web", "started", undefined, "up_to_10m"]);
  assert.doesNotMatch(JSON.stringify(started), /secret/);
  await f.stop(web);
  await web.start("!stop");
  const dropped = await next("waka_credit_request_continued");
  assert.deepEqual([dropped.channel, dropped.outcome, dropped.reason], ["web", "dropped", "cancelled"]);
});
