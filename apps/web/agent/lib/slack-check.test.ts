import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import type { SlackChannelState } from "eve/channels/slack";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { invalidateSlackConnections, slackConnectionForTeam } from "../../lib/slack-connection";
import slack from "../channels/slack";
import { slackSessionAddress } from "./slack-auth";
import { parseSlackCheckMark } from "./slack-follow";
import { slackWorkspace } from "./slack-room-fixture";
import { muteSlackThread, recordSlackInboundEvent, recordSlackOutboundMessage, recordWakaSlackPost } from "./slack-thread-cache";
import type { MemberAuth } from "./tool-support";

after(() => db.$client.end());
type Event = { type: string; scope?: object; data: object };
const secret = "checks-local";

async function setup(t: TestContext, channel = "CROOM", shared = true) {
  invalidateSlackConnections();
  const f = await slackWorkspace(t);
  process.env.SLACK_SIGNING_SECRET = secret;
  const { teamId } = f.makeContext(channel).channel.metadata;
  if (!shared) await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false }).where(eq(tables.slackConnection.slackTeamId, teamId));
  const connection = (await slackConnectionForTeam(teamId, true))!;
  let seq = 0;
  const base = Math.floor(Date.now() / 1000) - 60;
  const now = () => `${base}.${String(++seq).padStart(6, "0")}`;
  const root = now();
  const say = (text: string, user = "USENDER", ts = now()) => recordSlackInboundEvent(connection, { type: "event_callback",
    event: { type: "message", channel, channel_type: channel.startsWith("D") ? "im" : "channel", user, ts, thread_ts: root, text } });
  await say("<@UBOT> help me", "USENDER", root);
  const reply = async (text: string) => {
    const ts = now();
    await recordSlackOutboundMessage(connection.id, connection, "chat.postMessage", { channel, thread_ts: root, text }, { ok: true, ts });
    await recordWakaSlackPost(connection.id, channel, root, ts, text);
    return ts;
  };
  const events: Event[] = [];
  const auth = { principalId: f.userId, principalType: "user", issuer: connection.allowTeamAccountsInChannels && !channel.startsWith("D") ? `slack:${connection.id}:${f.memberId}:USENDER` : undefined };
  const turn = (turnId: string, by: { principalId: string; principalType: string; issuer?: string } = auth) => {
    const deliveryId = randomUUID();
    events.push({ type: "delivery.admitted", data: { deliveryId, principal: { id: by.principalId, type: by.principalType, issuer: by.issuer } } },
      { type: "turn.started", data: { turnId, cause: { deliveryId } } });
  };
  const settle = (turnId: string) => events.push({ type: "turn.settled", data: { turnId } });
  const live = { session: true };
  type Options = { auth: NonNullable<MemberAuth["current"]>; turnPolicy: string; idempotencyKey: string; state: Record<string, unknown> };
  const sent: { address: string; message: string; options: Options }[] = [];
  const keys = new Set<string>();
  const route = slack.routes.find(entry => entry.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  const queries: string[] = [];
  const react = async (ts: string, extra: object = {}, { retry, signedWith = secret }: { retry?: number; signedWith?: string } = {}) => {
    const body = JSON.stringify({ type: "event_callback", api_app_id: connection.appId, team_id: teamId, event_id: randomUUID(), event: {
      type: "reaction_added", user: "USENDER", reaction: "white_check_mark", item_user: "UBOT", item: { type: "message", channel, ts }, event_ts: now(), ...extra } });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const tasks: Promise<unknown>[] = [];
    const response = await route.handler(new Request("http://localhost/eve/v1/slack", { method: "POST", body, headers: {
      "content-type": "application/json", "x-slack-request-timestamp": timestamp, ...(retry && { "x-slack-retry-num": String(retry) }),
      "x-slack-signature": "v0=" + createHmac("sha256", signedWith).update(`v0:${timestamp}:${body}`).digest("hex") } }), {
      waitUntil: (task: Promise<unknown>) => { tasks.push(task); },
      resolveSession: async (address: string) => { queries.push(address); return live.session ? { async *stream() { yield* events; } } : undefined; },
      from: (address: string) => ({ send: async (message: string, options: Options) => {
        if (keys.has(options.idempotencyKey)) return; // Eve ignores a remembered key.
        keys.add(options.idempotencyKey); sent.push({ address, message, options });
      } }),
    } as unknown as RouteHandlerArgs<SlackChannelState>);
    await Promise.all(tasks);
    return { status: response.status, tasks: tasks.length };
  };
  return { ...f, connection, channel, root, say, reply, react, turn, settle, events, sent, live, queries, auth };
}

test("only a person's check mark on a recent message by Waka passes, before any lookup", () => {
  const ts = (Date.now() / 1000).toFixed(6);
  const event = { type: "reaction_added", user: "UA", reaction: "white_check_mark", item_user: "UBOT", item: { type: "message", channel: "CROOM", ts }, event_ts: ts };
  const parse = (extra: object) => parseSlackCheckMark({ botUserId: "UBOT" }, { type: "event_callback", event: { ...event, ...extra } });
  assert.deepEqual(parse({}), { channelId: "CROOM", ts, userId: "UA", reaction: "white_check_mark" });
  assert.ok(parse({ reaction: "heavy_check_mark" }));
  for (const extra of [{ reaction: "eyes" }, { reaction: "tada" }, { reaction: "x" }, { reaction: "negative_squared_cross_mark" }, { type: "reaction_removed" }, { user: "UBOT" }, { user: undefined },
    { item_user: "UB" }, { item_user: undefined }, { item: undefined }, { item: { type: "file", file: "F1" } }, { item: { type: "message", channel: "CROOM", ts: "1.1" } }]) {
    assert.equal(parse(extra), undefined, JSON.stringify(extra));
  }
  assert.equal(parseSlackCheckMark({ botUserId: "UBOT" }, null), undefined);
});

test("a check mark continues the asker's idle thread once, as them", async t => {
  const f = await setup(t);
  const captured = captureProductEvents(t);
  f.turn("t1"); f.settle("t1");
  const old = await f.reply("First draft is ready.");
  const ts = await f.reply("Please sign the contract, then tell me.");
  for (const extra of [{ reaction: "tada" }, { user: "UBOT" }, { item_user: "USENDER" }]) assert.deepEqual(await f.react(ts, extra), { status: 200, tasks: 0 });
  assert.deepEqual(await f.react(ts, {}, { retry: 1 }), { status: 200, tasks: 0 });
  assert.equal((await f.react(ts, {}, { signedWith: "forged" })).status, 401);
  assert.equal(f.queries.length, 0, "nothing opened a session");
  await f.react(old);
  await f.react(ts, { user: "ULISTENER" });
  assert.equal(f.sent.length, 0, "an older message and a colleague start nothing");
  await Promise.all([f.react(ts), f.react(ts, { reaction: "heavy_check_mark" })]);
  assert.equal(f.sent.length, 1);
  const [{ address, message, options }] = f.sent;
  assert.equal(address, slackSessionAddress("CROOM:" + f.root, f.connection, { memberId: f.memberId }));
  assert.equal(options.auth.principalId, f.userId);
  assert.equal(options.auth.issuer, f.auth.issuer);
  assert.equal(options.auth.attributes.slackFollow, "true");
  assert.equal(options.turnPolicy, "queue");
  assert.equal(options.state.wakaTypedText, undefined);
  const event = await captured.next();
  assert.equal(event.event, "waka_follow_up_received");
  assert.equal(event.properties.kind, "reaction");
  const repeat = await captured.next();
  assert.deepEqual([repeat.uuid, repeat.timestamp], [event.uuid, event.timestamp], 'PostHog drops the repeat');
  // The exact payload is dropped when any request opened after the session read.
  const adapter = Reflect.get(slack, "adapter");
  for (const state of [{ wakaPromptOrder: ["a"], wakaPendingApprovals: { a: { kind: "approval" } } }, { wakaPromptOrder: ["b"], wakaPendingApprovals: { b: { kind: "budget" } } },
    { wakaPromptOrder: ["q"], wakaOpenOtherPrompts: ["q"] }, { wakaSignIns: { s: {} } }]) {
    assert.equal(await adapter.deliver({ ...options, message }, { state, session: { auth: { current: options.auth } } }), undefined);
  }
  assert.deepEqual((await adapter.deliver({ ...options, message }, { state: {}, session: { auth: { current: options.auth } } })).message, message);
});

test("a check mark is ignored while a turn runs, a request is open, someone wrote since, the thread is muted or has no session", async t => {
  const f = await setup(t);
  const ts = await f.reply("Shall I go on?");
  f.live.session = false;
  await f.react(ts);
  f.live.session = true;
  await f.react(ts);
  f.turn("t1");
  await f.react(ts);
  for (const kind of ["approval", "budget", "question", "sign-in"]) {
    f.events.push({ type: "interaction.opened", scope: { turnId: "t1" }, data: { interactionId: kind } });
    await f.react(ts);
    f.events.push({ type: "interaction.settled", data: { interactionId: kind } });
  }
  f.settle("t1");
  f.turn("t2", { principalId: "someone", principalType: "user", issuer: "slack:other" }); f.settle("t2");
  await f.react(ts);
  f.turn("t3"); f.settle("t3");
  await muteSlackThread(f.connection.id, f.channel, f.root, ts);
  await f.react(ts);
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:slack-mute"));
  f.room.senderGuest = true;
  await f.react(ts);
  f.room.senderGuest = false;
  f.room.external = true;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.id, f.connection.id));
  await f.react(ts);
  delete process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
  f.room.external = false;
  assert.equal(f.sent.length, 0);
  await f.say("I will handle it", "ULISTENER");
  await f.react(ts);
  assert.equal(f.sent.length, 0);
  const next = await f.reply("OK. Anything else?");
  await f.react(next);
  assert.equal(f.sent.length, 1, "the fixture itself can pass");
});

for (const [channel, shared] of [["DDM", true], ["CROOM", false]] as const) {
  test(`${channel} with ${shared ? "team" : "personal"} accounts: a check mark uses the person's own session, even after a scheduled run`, async t => {
    const f = await setup(t, channel, shared);
    f.turn("s1", { principalId: f.userId, principalType: "user", issuer: "scheduled:1" }); f.settle("s1");
    const ts = await f.reply("Reminder: send the weekly report.");
    await f.react(ts);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].address, JSON.stringify([channel + ":" + f.root, f.memberId]));
  });
}
