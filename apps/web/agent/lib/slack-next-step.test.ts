import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, generateNextStepToken, readNextStepActionSet, saveNextStepActionSet, tables } from "@waka/db";
import { dropTestUsers, makeTestMember } from "@waka/db/testing";
import type { ChannelSendOptions } from "eve/channels";
import { SessionNotActiveError } from "eve/sessions";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { handleSlackNextStepAction } from "./slack-next-step";
import { slackWorkspace } from "./slack-room-fixture";

after(() => db.$client.end());

async function buttons(t: TestContext, channelId = "CPUBLIC") {
  const bobId = randomUUID();
  const email = bobId + "@example.test";
  const { orgId, userId, memberId, room, makeContext } = await slackWorkspace(t, { UOTHER: email });
  await db.insert(tables.user).values({ id: bobId, name: "Bob", email, emailVerified: true });
  await makeTestMember(orgId, bobId);
  t.after(() => dropTestUsers([bobId]));
  room.members = ["USENDER", "UOTHER", "UBOT"];
  const threadTs = "123.456", messageTs = "123.789";
  const current = makeContext(channelId).session.auth.current;
  const teamId = String(Reflect.get(current.attributes, "slackTeamId"));
  const connection = await slackConnectionForTeam(teamId, true);
  assert.ok(connection);
  const token = generateNextStepToken();
  await saveNextStepActionSet({
    token, orgId, memberId, userId, requesterName: "Ada", locale: "en", channel: "slack",
    conversationKey: teamId + ":" + channelId + ":" + threadTs, replyId: "reply", sessionId: "old",
    auth: { ...current, attributes: { ...current.attributes, alwaysApprove: "delete", slackModelCommand: "deep" } },
    messageRef: { channel: "slack", teamId, channelId, ts: messageTs, threadTs },
    actions: [
      { kind: "prompt", label: "Yes", message: "Hidden request" },
      { kind: "prompt", label: "!deep", message: "Another hidden request" },
      { kind: "schedule", label: "Every day", message: "Schedule", requiresSpendConfirm: false,
        schedule: { kind: "weekly", weekdays: [1], minuteOfDay: 60, timeZone: "UTC", explicitTime: true, showTimeZone: false } },
    ],
  });
  const events: { address: string; text: string; options: ChannelSendOptions<Record<string, unknown>> }[] = [];
  const notices: string[] = [], posts: string[] = [];
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "hooks.slack.com") {
      notices.push(String(init?.body));
      return new Response("ok");
    }
    if (url.pathname.endsWith("chat.postMessage")) {
      posts.push(decodeURIComponent(String(init?.body)).replaceAll("+", " "));
      return Response.json({ ok: true, channel: channelId, ts: "124." + posts.length });
    }
    return original(input, init);
  });
  const stats = captureProductEvents(t);
  let fail = false, gone = false;
  const direct = channelId.startsWith("D");
  const waiting = new Set<string>(), asked: string[] = [];
  const click = (sender: string, i = 0, ts = messageTs) => handleSlackNextStepAction({
    actionValue: JSON.stringify({ t: token, i }), userId: sender, teamId, channelId, messageTs: ts,
    responseUrl: "https://hooks.slack.com/actions/" + teamId + "/1/test", connection,
    args: {
      attachSession: (session: string) => ({
        send: async (text: string, options: ChannelSendOptions<Record<string, unknown>>) => {
          if (gone) throw new SessionNotActiveError();
          events.push({ address: session, text, options });
          return {};
        },
      }),
      from: (address: string) => ({
        send: async (text: string, options: ChannelSendOptions<Record<string, unknown>>) => {
          if (fail) throw new Error("temporarily unavailable");
          events.push({ address, text, options });
          return {};
        },
      }),
    } as never,
    waitsFor: async (address, auth) => {
      asked.push(address);
      assert.equal(auth.issuer?.startsWith("slack:" + connection.id + ":"), direct ? undefined : true, "the principal of the thread, which Eve compares");
      return waiting.has(String(Reflect.get(auth.attributes, "slackUserId")));
    },
  });
  return { click, waiting, asked, posts, notices, events, stats, userId, bobId, room, connection, memberId, orgId, token,
    fail: (value: boolean) => { fail = value; }, end: () => { gone = true; } };
}

test("Slack colleagues can independently use the existing buttons as new questions, never as decisions or commands", async t => {
  const b = await buttons(t);
  await Promise.all([b.click("USENDER"), b.click("UOTHER")]);
  await b.click("USENDER", 1);
  await b.click("UOTHER");
  assert.equal(b.events.length, 3);
  assert.equal(new Set(b.events.map(e => e.options.idempotencyKey)).size, 3);
  assert.ok(b.notices.some(text => /already asked/.test(text)));
  assert.equal(b.posts.length, 3);
  assert.match(b.posts.join(" "), /Bob.*Yes/);
  for (const { address, text, options } of b.events) {
    assert.deepEqual(JSON.parse(address), ["CPUBLIC:123.456", "team", b.connection.id]);
    assert.equal(options.turnPolicy, "queue");
    assert.equal(options.answerText, "");
    assert.equal(options.state?.wakaTypedText, undefined);
    assert.ok(options.auth?.issuer?.startsWith("slack:" + b.connection.id + ":"));
    assert.equal(options.auth?.principalId, options.auth?.attributes.slackUserId === "UOTHER" ? b.bobId : b.userId);
    assert.match(text, /Yes|!deep/);
    assert.doesNotMatch(JSON.stringify({ text, options }), /[Hh]idden|alwaysApprove|slackModelCommand/);
  }
  const clicks = [await b.stats.next(), await b.stats.next(), await b.stats.next()];
  assert.equal(new Set(clicks.map(event => event.uuid)).size, 3);
  assert.equal(new Set(clicks.map(event => event.distinct_id)).size, 2);
  assert.equal((await readNextStepActionSet(b.orgId, b.memberId, b.token))?.status, "open");
});

test("a failed dispatch can retry without resetting other clicks; schedules, moved cards and outside rooms stay restricted", async t => {
  const b = await buttons(t);
  await b.click("UOTHER", 2);
  await b.click("UOTHER", 0, "999.999");
  b.room.external = true;
  await b.click("UOTHER");
  b.room.external = false;
  b.room.members = ["USENDER", "UBOT"];
  await b.click("UOTHER");
  assert.equal(b.posts.length, 0);
  b.room.members.push("UOTHER");
  b.fail(true);
  await b.click("USENDER");
  b.fail(false);
  await b.click("USENDER");
  assert.equal(b.events.length, 1);
});

test("a click is not sent while the thread waits for the person who clicked, and works once that is done", async t => {
  const b = await buttons(t);
  b.waiting.add("USENDER");
  await b.click("USENDER");
  assert.deepEqual([b.events.length, b.posts.length], [0, 0], "Eve would withdraw the open request, even for a queued message");
  assert.match(b.notices.join(" "), /still waiting for you in this thread/);
  assert.deepEqual(b.asked.map(address => JSON.parse(address)), [["CPUBLIC:123.456", "team", b.connection.id]]);
  // Someone else's question waits in Eve's queue.
  await b.click("UOTHER");
  assert.deepEqual(b.events.map(event => event.options.auth?.principalId), [b.bobId]);
  b.waiting.clear();
  await b.click("USENDER");
  assert.deepEqual(b.events.map(event => event.options.auth?.principalId), [b.bobId, b.userId], "the first click used nothing up");
  assert.equal(b.notices.length, 1);
});

test("a schedule button and a group DM's button run as the person who clicked, so that person can answer their cards", async t => {
  for (const [channel, index, ended] of [["CPUBLIC", 2, false], ["CPUBLIC", 2, true], ["GGROUP", 0, false], ["GGROUP", 2, false], ["DDM", 2, false]] as const) await t.test(`${channel} ${index}${ended ? " ended" : ""}`, async t => {
    const b = await buttons(t, channel);
    if (ended) b.end();
    b.waiting.add("USENDER");
    await b.click("USENDER", index);
    assert.equal(b.events.length, 0, "Eve would withdraw the open request");
    assert.match(b.notices.join(" "), /still waiting for you in this thread/);
    assert.equal((await readNextStepActionSet(b.orgId, b.memberId, b.token))?.status, "open", "the button is not used up");
    b.waiting.clear();
    await b.click("UOTHER", index);
    assert.equal(b.events.length, 0, "a colleague can't use it");
    await b.click("USENDER", index);
    assert.equal(b.events.length, 1);
    const [{ address, options }] = b.events;
    assert.equal(address, ended ? JSON.stringify([channel + ":123.456", "team", b.connection.id]) : "old");
    // The same as for a message this person types there (slackMemberAuth). A DM has one person and no issuer.
    assert.equal(options.auth?.issuer, channel === "DDM" ? undefined : `slack:${b.connection.id}:${b.memberId}:USENDER`);
    assert.equal(options.auth?.principalId, b.userId);
  });
});
