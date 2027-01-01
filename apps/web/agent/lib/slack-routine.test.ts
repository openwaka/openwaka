import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { proactiveTeam } from "./proactive-fixture";

after(() => db.$client.end());

// Loads the history limits in its own test process, as an app Slack has not listed yet.
process.env.WAKA_MULTI_TEAM = "1";
process.env.SLACK_MARKETPLACE_APPROVED = "";

test("before Slack lists the app, a check-in sees every channel with saved messages and records only numbers", async t => {
  const { runDueRoutine } = await import("./proactive-runner");
  const { recordSlackInboundEvent } = await import("./slack-thread-cache");
  const { recordHumanActivity } = await import("../../lib/proactive-updates");
  const team = await proactiveTeam(t), { slack, orgId, connection } = team;
  const events = captureProductEvents(t);
  const open = (id: string) => {
    slack.channels.set(id, { ...slack.channels.get(slack.rooms.room)!, id, name: id.toLowerCase() });
    slack.rosters.set(id, slack.rosters.get(slack.rooms.room)!);
    return id;
  };
  const saved = [slack.rooms.room, open("CSAVED1"), open("CSAVED2")];
  const cold = [open("CCOLD1"), open("CCOLD2")];
  const hidden = [slack.rooms.private, slack.rooms.guest, slack.rooms.connect];
  for (const channel of [...saved, ...hidden]) {
    const event = team.say("alice", "SAVED-" + channel, { channel, ageMs: 60_000 });
    await recordSlackInboundEvent(connection, { type: "event_callback", event });
  }
  for (const channel of cold) team.say("alice", "COLD-" + channel, { channel, ageMs: 60_000 });
  await recordHumanActivity(orgId);
  const [row] = await db.insert(tables.proactiveRoutineState)
    .values({ organizationId: orgId, kind: "heartbeat", nextEligibleAt: new Date(Date.now() - 1_000) }).returning();
  const read = (channel: string) => ({ tool: "read_channel", input: { channel } });
  team.steps.push([...saved, ...hidden].map(read), cold.map(read),
    [{ tool: "no_action", input: { reason: "PRIVATE-WORDS of the model", category: "could_not_read" } }]);

  assert.equal(await runDueRoutine(row!), "silent");
  const seen = team.prompts.at(-1)!.prompt;
  for (const channel of saved) assert.ok(seen.includes("SAVED-" + channel), channel);
  for (const channel of hidden) assert.ok(!seen.includes("SAVED-" + channel), channel);
  assert.equal(cold.filter(channel => seen.includes("COLD-" + channel)).length, 1, "one channel a minute can still be read from Slack");
  assert.equal(slack.calls.filter(call => call.op === "conversations.history").length, 1, "saved channels leave that read free");

  const { properties } = await events.next();
  const { steps, cost_micros, channels_read, channels_saved, threads_read, reads_refused, end_reason } = properties;
  assert.deepEqual({ steps, cost_micros, channels_read, channels_saved, threads_read, reads_refused, end_reason },
    { steps: 3, cost_micros: 3_000, channels_read: 4, channels_saved: 3, threads_read: 0, reads_refused: 1, end_reason: "could_not_read" });
  assert.doesNotMatch(JSON.stringify(properties), /PRIVATE-WORDS|SAVED-|COLD-|CSAVED/);
});

test("a check-in sees new replies in a thread whose first message is a day old or was never saved, until they are deleted", async t => {
  const { runDueRoutine } = await import("./proactive-runner");
  const { recordSlackInboundEvent, readSlackChannelCache } = await import("./slack-thread-cache");
  const { recordHumanActivity } = await import("../../lib/proactive-updates");
  const team = await proactiveTeam(t), { slack, orgId, connection } = team, channel = slack.rooms.room, hour = 3_600_000;
  const receive = (event: Record<string, unknown>, envelope = {}) =>
    recordSlackInboundEvent(connection, { type: "event_callback", event: { channel_type: "channel", ...event }, ...envelope });
  const reply = async (thread: string, text: string, ageMs: number, edit = {}, envelope = {}) => {
    const event = team.say("alice", text, { channel, ageMs, thread });
    await receive({ ...event, ...edit }, envelope);
    return event;
  };
  const neverSaved = team.say("alice", "ROOT-NEVER-SAVED", { ageMs: 43 * hour });
  const expired = team.say("alice", "ROOT-EXPIRED", { ageMs: 25 * hour });
  await receive(expired);
  const fresh = team.say("alice", "ROOT-FRESH", { ageMs: 5 * hour });
  await receive(fresh);

  await reply(neverSaved.ts, "BLOCKED-ON-TAX-ID", 20 * hour);
  await reply(expired.ts, "REPLY-TO-EXPIRED", 3 * hour);
  await reply(fresh.ts, "REPLY-TO-FRESH", 2 * hour);
  await reply(neverSaved.ts, "REPLY-TOO-OLD", 25 * hour);
  await reply(neverSaved.ts, "REPLY-IN-PRIVATE", hour, { channel_type: "group" });
  await reply(neverSaved.ts, "REPLY-WITH-GUESTS", hour, {}, { is_ext_shared_channel: true });
  const edited = await reply(expired.ts, "BEFORE-EDIT", hour);
  await receive({ type: "message", subtype: "message_changed", channel, message: { ...edited, text: "AFTER-EDIT", edited: { ts: slack.ts() } } });
  const deleted = await reply(neverSaved.ts, "REPLY-DELETED", hour);
  await receive({ type: "message", subtype: "message_deleted", channel, deleted_ts: deleted.ts, previous_message: deleted });
  await receive(deleted);

  await recordHumanActivity(orgId);
  const [row] = await db.insert(tables.proactiveRoutineState)
    .values({ organizationId: orgId, kind: "heartbeat", nextEligibleAt: new Date(Date.now() - 1_000) }).returning();
  team.steps.push([{ tool: "read_channel", input: { channel } }], [{ tool: "no_action", input: { reason: "Checked.", category: "not_sure" } }]);
  assert.equal(await runDueRoutine(row!), "silent");
  const seen = team.prompts.at(-1)!.prompt;
  assert.match(seen, new RegExp(`\\[reply in thread_ts=${neverSaved.ts}\\]: BLOCKED-ON-TAX-ID`));
  assert.match(seen, new RegExp(`\\[reply in thread_ts=${expired.ts}\\]: REPLY-TO-EXPIRED`));
  assert.match(seen, new RegExp(`\\[thread: 1 replies, thread_ts=${fresh.ts}\\]: ROOT-FRESH`), "the first message already names its replies");
  assert.ok(seen.includes("AFTER-EDIT"));
  for (const hidden of ["REPLY-TO-FRESH", "REPLY-TOO-OLD", "REPLY-IN-PRIVATE", "REPLY-WITH-GUESTS", "BEFORE-EDIT", "REPLY-DELETED"]) assert.ok(!seen.includes(hidden), hidden);
  assert.equal(slack.calls.filter(call => call.op === "conversations.history").length, 0);

  // A busy thread keeps three replies, so it cannot push out the others.
  for (let index = 0; index < 25; index++) await reply(expired.ts, `BUSY-${index}`, 60_000 - index * 1_000);
  const cached = await readSlackChannelCache(connection.id, channel);
  assert.deepEqual(cached?.threadReplies?.map(message => message.text), ["BLOCKED-ON-TAX-ID", "REPLY-TO-FRESH", "BUSY-22", "BUSY-23", "BUSY-24"]);
});

test("nothing saved means that nobody wrote only after a whole day of saving", async t => {
  const { slackReader } = await import("./slack-routine");
  const { claimSlackHistoryRead, clearSlackThreadCache, restartSlackSaving, savedSlackChannelForADay } = await import("./slack-thread-cache");
  const { slack, connection } = await proactiveTeam(t), channel = slack.rooms.room, hour = 3_600_000;
  const read = () => slackReader({ connection, savedFirst: true }).read({ id: channel, name: "room" }, {});
  // Another channel used this minute's read.
  await claimSlackHistoryRead(connection.slackTeamId);

  assert.ok("error" in await read(), "the first check only starts the count");
  await restartSlackSaving(connection.id, channel, Date.now() - 23 * hour);
  assert.ok("error" in await read(), "Setall joined, or lost a message, less than a day ago");
  await restartSlackSaving(connection.id, channel, Date.now() - 24 * hour + 60_000);
  const quiet = await read();
  assert.ok(!("error" in quiet));
  assert.deepEqual([quiet.saved, quiet.hasMore, quiet.messages], [true, true, []]);
  assert.match(String(quiet.context), /Nobody wrote in this channel or its threads in the last 24 hours/);

  await clearSlackThreadCache(connection.id);
  assert.equal(await savedSlackChannelForADay(connection.id, channel), false, "a new connection starts again");
});

test("on a Monday, saved messages say what they leave out and the time before them comes from Slack", async t => {
  const { runDueRoutine } = await import("./proactive-runner");
  const { hydrateSlackChannelCache } = await import("./slack-thread-cache");
  const { slackReader } = await import("./slack-routine");
  const { recordHumanActivity } = await import("../../lib/proactive-updates");
  const team = await proactiveTeam(t), { slack, orgId, connection } = team, channel = slack.rooms.room;
  const events = captureProductEvents(t);
  team.say("alice", "FRIDAY-QUESTION", { ageMs: 64 * 3_600_000 });
  const monday = team.say("carol", "MONDAY-HELLO", { ageMs: 60_000 });
  await hydrateSlackChannelCache(connection.id, channel, [monday], true);

  const page = await slackReader({ connection, savedFirst: true }).read({ id: channel, name: "room" }, {});
  assert.ok(!("error" in page));
  assert.deepEqual([page.saved, page.hasMore, page.messages.length], [true, true, 1], "a complete cache still says that there is more");

  await recordHumanActivity(orgId);
  const [row] = await db.insert(tables.proactiveRoutineState).values({
    organizationId: orgId, kind: "heartbeat", nextEligibleAt: new Date(Date.now() - 1_000), lastRunAt: new Date(Date.now() - 66 * 3_600_000),
  }).returning();
  team.steps.push([{ tool: "read_channel", input: { channel } }], [{ tool: "read_channel", input: { channel, beforeTs: monday.ts } }], new Error("model"));
  assert.equal(await runDueRoutine(row!), "failed");
  const [start, first, second] = team.prompts.map(item => item.prompt);
  assert.match(start!, /more than 24 hours ago/);
  assert.match(first!, /only the last 24 hours, and at most 20/);
  assert.ok(first!.includes("MONDAY-HELLO") && !first!.includes("FRIDAY-QUESTION") && !first!.includes("rate limited"));
  assert.ok(second!.includes("FRIDAY-QUESTION"));
  const { properties } = await events.next();
  assert.deepEqual([properties.outcome, properties.steps, properties.cost_micros, properties.channels_read, properties.end_reason], ["failed", 2, 2_000, 1, undefined]);
});

test("Workflow Discovery is told to read back before one saved day and finds the earlier ones", async t => {
  const { runRoutineTurn } = await import("./proactive-runner");
  const { hydrateSlackChannelCache } = await import("./slack-thread-cache");
  const { slackRoutineChat } = await import("./slack-routine");
  const { routineTeam } = await import("../../lib/proactive-updates");
  const team = await proactiveTeam(t), { slack, orgId, connection } = team, channel = slack.rooms.room, day = 86_400_000;
  team.say("alice", "REPORT-15-DAYS", { ageMs: 15 * day });
  team.say("alice", "REPORT-8-DAYS", { ageMs: 8 * day });
  const today = team.say("alice", "REPORT-TODAY", { ageMs: 60_000 });
  await hydrateSlackChannelCache(connection.id, channel, [today], true);
  team.steps.push([{ tool: "read_channel", input: { channel } }], [{ tool: "read_channel", input: { channel, beforeTs: today.ts } }],
    [{ tool: "no_action", input: { reason: "Checked.", category: "not_sure" } }]);
  const info = (await routineTeam(orgId))!;
  const run = await runRoutineTurn("workflow_discovery", info, slackRoutineChat(info, connection));
  const [start, first, second] = team.prompts.map(item => item.prompt);
  assert.match(start!, /That cannot show a rhythm: read further back with beforeTs/);
  assert.ok(first!.includes("REPORT-TODAY") && !first!.includes("REPORT-8-DAYS"));
  assert.ok(second!.includes("REPORT-8-DAYS") && second!.includes("REPORT-15-DAYS"));
  assert.deepEqual([run.outcome, run.seen.end_reason], ["silent", "not_sure"]);
});
