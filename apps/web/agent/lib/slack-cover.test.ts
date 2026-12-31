import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db, grantManualCredits, LocalDirBlobStore, publishDoc, readCreditBalance, tables, UNATTRIBUTED_CHARGE_CHANNEL } from "@waka/db";
import { eq } from "drizzle-orm";

import type { RouteHandlerArgs } from "eve/channels";
import type { SlackChannelState } from "eve/channels/slack";
import { envelope, signed } from "../../evals/slack/events";
import { readUsageBreakdown } from "../../lib/api/billing-usage";
import channel from "../channels/slack";
import { coverCandidate, coverQuestion, coverReply, detectOutOfOfficeStatus, observeSlackMessage, sendCoverRecap } from "./slack-cover";
import { proactiveTeam } from "./proactive-fixture";
import { skipChannelPost } from "./slack-channel-filter";
import { hasCoverRecap, rememberCover } from "./slack-proactive-cache";
import { recordSlackInboundEvent } from "./slack-thread-cache";

after(() => db.$client.end());

test("only an away status counts as out of office", () => {
  const now = Date.now(), hours = (count: number) => Math.floor(now / 1_000) + count * 3_600;
  const status = (status_text: string, status_emoji = "", status_expiration = 0) => detectOutOfOfficeStatus({ status_text, status_emoji, status_expiration }, now);
  for (const text of ["OOO until Monday", "On vacation", "PTO", "Out of office", "out of the office", "休假中", "今天请假", "De férias até sexta", "Im Urlaub", "Parental leave"]) {
    assert.ok(status(text), text);
  }
  assert.ok(status("", ":palm_tree:") && status("Back in January", ":date:", hours(72)));
  for (const text of ["", "In a meeting", "Focusing", "Working remotely", "Cooooking", "Leaving at 5"]) assert.ok(!status(text), text);
  assert.ok(!status("In a meeting", ":calendar:", hours(1)), "a meeting is not an absence");
  assert.ok(!status("On vacation", ":palm_tree:", hours(-1)), "the status has ended");
  assert.ok(!detectOutOfOfficeStatus(undefined));
});

test("a message qualifies only when a person mentions one other person", () => {
  const event = { type: "message", channel: "C1", user: "U1", ts: "1.1", text: "<@U2> where is the plan" };
  assert.deepEqual(coverCandidate(event, "UBOT"), { channel: "C1", user: "U1", ts: "1.1", text: event.text, threadTs: "1.1", absentId: "U2" });
  assert.equal(coverCandidate({ ...event, thread_ts: "0.9" }, "UBOT")?.threadTs, "0.9");
  for (const change of [
    { text: "Where is the plan" }, { text: "<@U1> note to self" }, { text: "<@U2> <@U3> hi" }, { text: "<@U2> <@UBOT> hi" }, { text: "<@U2> <!here> hi" },
    { channel: "D1" }, { channel_type: "mpim" }, { bot_id: "B1" }, { subtype: "message_changed" }, { edited: { ts: "1.2" } }, { user: "UBOT" },
  ]) assert.equal(coverCandidate({ ...event, ...change }, "UBOT"), null, JSON.stringify(change));
});

test("an answer always carries its label, source and disclaimer", () => {
  const source = [{ title: "Launch [plan]", url: "https://docs.example.test/d/1" }];
  const text = coverReply("en", "Dana *Lee*", "<!channel> 4 March.", source);
  assert.equal(text, "_Covering while Dana Lee is out_\n\n4 March.\n\nSource: [Launch plan](https://docs.example.test/d/1)\n\n" +
    "_I can only share what the team has written down. I can't approve or decide anything for Dana Lee._");
  for (const locale of ["zh", "pt-BR", "de"] as const) {
    const localized = coverReply(locale, "Dana", "4 March.", source);
    assert.ok(localized.split("Dana").length === 3 && localized.includes(source[0]!.url) && !localized.includes("Covering"));
  }
});

async function coverTeam(t: Parameters<typeof proactiveTeam>[0]) {
  const team = await proactiveTeam(t);
  await db.update(tables.organization).set({ coverOutOfOffice: true }).where(eq(tables.organization.id, team.orgId));
  team.away("carol");
  const text = "The launch is on 4 March.";
  const { doc } = await publishDoc({
    title: "Launch plan", actor: { organizationId: team.orgId, userId: team.adminId }, bytes: Buffer.from("<html><body>" + text + "</body></html>"),
    source: Buffer.from(text), assets: [], blobs: new LocalDirBlobStore(team.blobs),
  });
  const read = [{ tool: "read_team_doc", input: { docId: doc.id } }];
  const answer = (sources = ["doc:" + doc.id]) => [{ tool: "post_cover_answer", input: { answer: "The launch is on 4 March.", language: "en", sources } }];
  return { ...team, read, answer, ask: (text = "when is the launch", options: Parameters<typeof team.say>[2] = {}) => team.say("alice", `<@${team.slack.users.carol}> ${text}`, options) };
}

test("a documented fact is answered once in the thread, with read-only tools", async t => {
  const team = await coverTeam(t), { slack, connection } = team;
  team.steps.push(team.answer(), team.read, team.answer(), [{ tool: "no_cover", input: { reason: "Done" } }]);
  const question = team.ask();
  assert.equal(await coverQuestion(connection, question), "delivered");
  assert.deepEqual(team.prompts[0]!.tools.sort(), ["list_channels", "list_team_docs", "no_cover", "post_cover_answer", "read_channel", "read_team_doc"]);
  assert.equal(slack.accepted.length, 1, "an uncited source is refused first");
  const [reply] = slack.accepted;
  assert.deepEqual([reply!.channel, reply!.thread_ts], [slack.rooms.room, question.ts]);
  assert.match(JSON.stringify(reply), /Covering while Carol is out/);
  assert.equal(await coverQuestion(connection, team.ask("and where", { thread: question.ts })), null, "one answer per thread");

  // Nothing is sent while the teammate is still away. Afterwards one of two simultaneous messages brings the recap.
  assert.equal(await sendCoverRecap(connection, slack.users.carol), false);
  assert.ok(await hasCoverRecap(connection.id, slack.users.carol));
  team.away("carol", { status_text: "", status_emoji: "" });
  const sent = await Promise.all([1, 2].map(() => sendCoverRecap(connection, slack.users.carol)));
  assert.deepEqual(sent.sort(), [false, true]);
  const recap = slack.accepted.at(-1)!;
  assert.equal(recap.channel, slack.dm(slack.users.carol));
  assert.ok(JSON.stringify(recap).includes(question.ts));
  assert.equal(slack.accepted.length, 2);
});

test("silence, a missing source and a returning teammate post nothing", async t => {
  const team = await coverTeam(t), { slack, connection } = team;
  team.steps.push([{ tool: "no_cover", input: { reason: "Approval" } }]);
  assert.equal(await coverQuestion(connection, team.ask("can you approve this?")), "silent");
  team.steps.push(team.answer(), [{ tool: "no_cover", input: { reason: "No source" } }]);
  assert.equal(await coverQuestion(connection, team.ask()), "silent");
  team.steps.push(new Error("model"));
  assert.equal(await coverQuestion(connection, team.ask()), "failed");
  // The teammate answers while the model is reading.
  const question = team.ask();
  slack.before = async op => {
    if (op === "chat.getPermalink" || team.prompts.length < 5 || slack.messages.some(message => message.user === slack.users.carol)) return;
    await recordSlackInboundEvent(connection, { type: "event_callback", event: team.say("carol", "4 March", { thread: question.ts }) });
  };
  team.steps.push(team.read, team.answer(), [{ tool: "no_cover", input: { reason: "Done" } }]);
  assert.equal(await coverQuestion(connection, question), "silent");
  assert.equal(slack.accepted.length, 0);
});

test("messages that do not qualify never reach the model", async t => {
  const team = await coverTeam(t), { slack, connection } = team;
  const none = async (event: unknown, why: string) => assert.equal(await coverQuestion(connection, event), null, why);
  await none(team.ask("hi", { channel: slack.rooms.connect }), "external channel");
  await none(team.ask("hi", { channel: slack.rooms.guest }), "channel with a guest");
  await none(team.say("guest", `<@${slack.users.carol}> hi`), "guest sender");
  await none(team.say("alice", `<@${slack.users.bob}> hi`), "present teammate");
  team.away("guest");
  await none(team.say("alice", `<@${slack.users.guest}> hi`), "guest mentioned");
  const answered = team.ask("answered already");
  team.say("carol", "On it", { thread: answered.ts });
  await none(answered, "answered by the teammate");
  await db.update(tables.organization).set({ coverOutOfOffice: false }).where(eq(tables.organization.id, team.orgId));
  await none(team.ask(), "turned off");
  assert.equal(team.prompts.length, 0);
});

test("every internal message counts as activity, and a recap keeps five threads", async t => {
  const team = await proactiveTeam(t), { slack, connection, orgId } = team;
  const activity = async () => (await db.query.organization.findFirst({ where: { id: orgId }, columns: { lastHumanActivityAt: true } }))!.lastHumanActivityAt;
  await observeSlackMessage(connection, { ...team.say("priya", "Hello"), user_team: slack.external });
  await observeSlackMessage(connection, { ...team.say("alice", "Hello"), bot_id: "B1" });
  assert.equal(await activity(), null);
  await observeSlackMessage(connection, team.say("alice", "Hello"));
  assert.ok(await activity());

  for (let index = 1; index <= 7; index++) await rememberCover(connection.id, slack.users.alice, "https://paper-kite.example.test/" + index);
  await observeSlackMessage(connection, team.say("alice", "I'm back"));
  const links = [...JSON.stringify(slack.accepted.at(-1)).matchAll(/example\.test\/(\d)/g)].map(match => match[1]);
  assert.deepEqual([...new Set(links)], ["3", "4", "5", "6", "7"]);
});

/** Sends signed Slack events to the channel's webhook and collects the turns it starts. */
function slackDelivery({ slack }: Awaited<ReturnType<typeof proactiveTeam>>) {
  process.env.SLACK_SIGNING_SECRET = "local-signing-secret";
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  const route = channel.routes.find(entry => entry.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  const sends: { message: string; auth: { attributes: Record<string, string> }; state: { threadTs: string; quiet?: boolean }; idempotencyKey: string }[] = [];
  const deliver = async (event: Record<string, unknown>, retry = false) => {
    const pending: Promise<unknown>[] = [];
    const request = signed({ ...envelope(slack, event), event_id: "Ev" + event.ts });
    const response = await route.handler(new Request("http://localhost/eve/v1/slack", {
      method: "POST", body: request.body, headers: { ...request.headers, ...(retry && { "x-slack-retry-num": "1" }) },
    }), {
      resolveSession: async () => undefined,
      from: () => ({ send: async (message: string, options: typeof sends[number]) => sends.push({ ...options, message }) }),
      waitUntil: (task: Promise<unknown>) => pending.push(task),
    } as unknown as RouteHandlerArgs<SlackChannelState>);
    assert.equal(response.status, 200);
    await Promise.all(pending);
  };
  return { sends, deliver };
}

test("only verified new internal posts enter quiet channel turns, with priority for away cover", async t => {
  const team = await coverTeam(t), { slack, orgId } = team;
  const { sends, deliver } = slackDelivery(team);
  const post = () => ({ ...team.say("alice", "When is the launch?"), channel_type: "channel" });
  const reads = t.mock.method(db.query.slackChannelPolicy, "findFirst");
  const { room, connect, guest, private: privateRoom, group } = slack.rooms;
  await db.insert(tables.slackChannelPolicy).values({ organizationId: orgId, slackTeamId: slack.team, slackChannelId: room, replyWithoutMention: false });
  await deliver(post());
  assert.equal(reads.mock.callCount(), 1, "only one channel policy lookup when opted out");
  reads.mock.restore();
  assert.equal(slack.calls.length, 0, "no Slack API lookup when opted out");
  assert.equal(team.decisions.length, 0, "no decision call when opted out");
  await db.delete(tables.slackChannelPolicy).where(eq(tables.slackChannelPolicy.organizationId, orgId));
  await db.insert(tables.slackChannelPolicy).values([room, connect, guest, privateRoom, group].map(slackChannelId =>
    ({ organizationId: orgId, slackTeamId: slack.team, slackChannelId, replyWithoutMention: true })));
  for (const change of [
    { channel: connect }, { channel: guest }, { channel: group, channel_type: "mpim" },
    { user: slack.users.guest }, { user: slack.users.other, bot_id: "B1" }, { user: slack.users.bot },
    { edited: { ts: slack.ts() } }, { subtype: "channel_topic" }, { thread_ts: slack.ts() },
  ]) await deliver({ ...post(), ...change });
  const unknown = slack.channels.get(room)!;
  slack.channels.delete(room);
  await deliver(post());
  slack.channels.set(room, unknown);
  assert.equal(sends.length, 0);
  const members = () => db.$count(tables.member, eq(tables.member.organizationId, orgId));
  assert.equal(await members(), 1, "ignored posts did not join anyone");
  assert.ok(!team.decisions.some(call => call.state.includes(connect)), "external posts are never judged");
  const lookups = () => slack.calls.filter(call => call.op === "users.list" || call.op === "conversations.members").length;
  const before = lookups();
  team.forWaka.push(0.1);
  await deliver({ ...post(), text: "Lunch at noon anyone?" });
  assert.match(team.decisions.at(-1)!.state, /Lunch at noon anyone\?/);
  assert.deepEqual([sends.length, await members(), lookups()], [0, 1, before], "clear chatter stops before member lookups and any turn");
  const question = post();
  await deliver(question);
  await deliver(question);
  await deliver(question, true);
  assert.equal(sends.length, 1);
  assert.equal(await members(), 2, "the first eligible post joins the sender");
  assert.deepEqual([sends[0].state.threadTs, sends[0].state.quiet, sends[0].auth.attributes.slackFollow], [question.ts, true, "true"]);
  assert.equal(sends[0].auth.attributes.slackSearchTs, sends[0].state.threadTs, "an unmentioned post starts its own thread");
  assert.match(JSON.stringify(sends[0].message), /admin asked you to read every new message/);
  assert.equal(sends[0].idempotencyKey, "Ev" + question.ts);
  await deliver({ ...post(), channel: privateRoom, channel_type: "group", subtype: "file_share" });
  assert.equal(sends.length, 2);
  const mention = { ...post(), text: "<@" + slack.users.bot + "> Help?" };
  await deliver(mention);
  await deliver({ ...mention, type: "app_mention" });
  assert.equal(sends.length, 3);
  assert.equal(sends[2].auth.attributes.slackFollow, undefined);
  team.steps.push(team.read, team.answer(), [{ tool: "no_cover", input: { reason: "Done" } }]);
  const away = team.ask();
  await deliver({ ...away, channel_type: "channel" });
  assert.equal(sends.length, 3, "no second turn for an away cover");
  assert.equal(slack.accepted.filter(m => m.thread_ts === away.ts).length, 1);
});

test("internal channels reply without a mention by default, keep opt-out exceptions and never open external, guest or unverified rooms", async t => {
  const team = await proactiveTeam(t), { slack, orgId } = team;
  const { sends, deliver } = slackDelivery(team);
  const { room, connect, guest, private: privateRoom, group } = slack.rooms;
  const post = (channel: string, channel_type = "channel") => ({ ...team.say("alice", "When is the launch?", { channel }), channel_type });
  await db.insert(tables.slackChannelPolicy).values({ organizationId: orgId, slackTeamId: slack.team, slackChannelId: room, replyWithoutMention: false });
  await deliver(post(room));
  assert.deepEqual([sends.length, slack.calls.length, team.decisions.length], [0, 0, 0], "an exception costs no Slack or decision call");

  await db.update(tables.slackChannelPolicy).set({ replyWithoutMention: null }).where(eq(tables.slackChannelPolicy.organizationId, orgId));
  await deliver(post(room));
  const joinedLater = "CLATER" + slack.team;
  slack.channels.set(joinedLater, { ...slack.channels.get(room), id: joinedLater });
  for (const [channel, type] of [[privateRoom, "group"], [joinedLater, "channel"]]) await deliver(post(channel, type));
  assert.equal(sends.length, 3, "a cleared exception, a channel without a policy and one joined later");
  assert.ok(sends.every(send => send.state.quiet && send.auth.attributes.slackFollow === "true"));

  for (const [channel, type] of [[connect, "channel"], [guest, "channel"], [group, "mpim"]]) await deliver(post(channel, type));
  slack.channels.delete(joinedLater);
  await deliver(post(joinedLater));
  await deliver({ ...post(room), user: slack.users.guest });
  assert.equal(sends.length, 3, "external, guest, group DM and unverified rooms still need a mention");

  const mention = { ...post(room), text: "<@" + slack.users.bot + "> Help?" };
  await deliver(mention);
  await deliver({ ...mention, type: "app_mention" });
  assert.equal(sends.length, 4, "a mention starts one turn");
  assert.equal(sends[3].auth.attributes.slackFollow, undefined);
});

test("the channel filter skips only clear chatter and lets everything uncertain through", async t => {
  const team = await proactiveTeam(t);
  const skip = (text = "Is the export broken?") => skipChannelPost(team.orgId, "C1", "1.1", text);
  team.forWaka.push(0.29, 0.3, new Error("gateway"));
  assert.deepEqual([await skip(), await skip(), await skip()], [true, false, false]);
  assert.equal(team.decisions.length, 3, "a failed call is not retried");
  await skip("<@U07AB12CD|bob> and <@W1>, can you look?");
  assert.match(team.decisions.pop()!.state, /:\\n@Alex \(a person\) and @Alex \(a person\), can you look\?/);
  assert.equal(await skip("  "), false, "a post with only files");
  process.env.WAKA_MODEL_BASE_URL = "http://127.0.0.1:9";
  assert.equal(await skip(), false, "a custom model endpoint has no gateway");
  assert.equal(team.decisions.length, 3);
});

/** A team with billing on, 1,000 micro-USD of credits and replies without a mention in every internal channel. */
async function payingTeam(t: Parameters<typeof proactiveTeam>[0]) {
  const team = await proactiveTeam(t), { orgId } = team;
  Object.assign(process.env, { WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "2" }); // The fixture isolates process.env for this test.
  await db.update(tables.slackConnection).set({ replyWithoutMention: true }).where(eq(tables.slackConnection.organizationId, orgId));
  await grantManualCredits(orgId, BigInt(1_000));
  const { sends, deliver } = slackDelivery(team);
  return {
    ...team, sends, deliver,
    post: (text = "Is the export broken?") => ({ ...team.say("alice", text), channel_type: "channel" }),
    charges: () => db.query.message.findMany({ where: { organizationId: orgId, role: "assistant" } }),
    balance: async () => Number(await readCreditBalance(orgId)),
  };
}

test("the team pays the gateway cost of each checked post once, also for chatter, without counting a run", async t => {
  const { orgId, adminId, forWaka, decisions, sends, deliver, post, charges, balance } = await payingTeam(t);
  const chatter = post("Lunch at noon anyone?");
  forWaka.push(0.1, 0.1);
  await deliver(chatter);
  assert.deepEqual([sends.length, await balance()], [0, 918], "a skipped post costs 41 micro-USD, doubled by the markup");
  await deliver(chatter);
  assert.equal(decisions.length, 1, "a known event is not checked again");
  assert.equal(await skipChannelPost(orgId, chatter.channel, chatter.ts, chatter.text), true);
  assert.deepEqual([decisions.length, (await charges()).length, await balance()], [2, 1, 918], "a second check of the post is not charged");
  await deliver(post());
  assert.deepEqual([sends.length, await balance()], [1, 836]);

  const rows = await charges();
  assert.deepEqual(rows.map(row => [row.model, row.costMicrosUsd, row.inputTokens, row.outputTokens, row.parts]), Array(2).fill(["typesafe-ai/jev", 41, 965, 56, []]));
  const [chat] = await db.query.chat.findMany({ where: { id: rows[0]!.chatId } });
  assert.equal(chat!.channelId, UNATTRIBUTED_CHARGE_CHANNEL);
  const usage = await readUsageBreakdown({ organizationId: orgId, userId: adminId, role: "admin" }, "7d", null);
  assert.ok(usage.scope === "team");
  assert.deepEqual([usage.totals, usage.activeDays], [{ totalMicros: "164", turnCount: 0 }, 0]);
  assert.deepEqual(usage.byMember.map(row => [row.userId, row.totalMicros]), [[null, "164"]], "no person pays for it");
});

test("a failed, late or costless check is free, and a charge that cannot be written holds up no post", async t => {
  const { orgId, forWaka, gateway, charges, balance } = await payingTeam(t);
  const warn = t.mock.method(console, "warn", () => {});
  const skip = (ts: string) => skipChannelPost(orgId, "C1", ts, "Is the export broken?");
  forWaka.push(new Error("gateway"));
  assert.equal(await skip("1.1"), false);
  const timeout = t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new DOMException("Timed out", "TimeoutError")));
  assert.equal(await skip("1.2"), false);
  timeout.mock.restore();
  assert.ok(!warn.mock.calls.some(call => String(call.arguments[0]).includes("unreconciled")));

  delete gateway.cost;
  forWaka.push(0.1);
  assert.equal(await skip("1.3"), true, "the answer still counts");
  assert.deepEqual(JSON.parse(String(warn.mock.calls.at(-1)!.arguments[0])), {
    event: "waka.billing.slack_filter_unreconciled", orgId, channelId: "C1", ts: "1.3", generationId: "gen_filter", inputTokens: 965, outputTokens: 56,
  });

  gateway.cost = "0.000041";
  const insert = t.mock.method(db, "insert", () => { throw new Error("database"); });
  forWaka.push(0.9, 0.1);
  assert.deepEqual([await skip("1.4"), await skip("1.5")], [false, true]);
  assert.equal(insert.mock.callCount(), 2);
  insert.mock.restore();
  assert.deepEqual([await charges(), await balance()], [[], 1_000]);
});

test("without credits a post is dropped unchecked and unanswered, while a mention still starts its turn", async t => {
  const { orgId, slack, decisions, sends, deliver, post, charges } = await payingTeam(t);
  const starter = (starterCreditsEligible: boolean) => db.update(tables.organization).set({ starterCreditsEligible }).where(eq(tables.organization.id, orgId));
  await db.update(tables.creditGrant).set({ remainingMicros: BigInt(0) }).where(eq(tables.creditGrant.organizationId, orgId));
  await starter(false);
  await deliver(post());
  assert.deepEqual([decisions.length, sends.length, slack.accepted.length, await charges()], [0, 0, 0, []]);
  await deliver({ ...post("<@" + slack.users.bot + "> Is the export broken?"), type: "app_mention" });
  assert.deepEqual([decisions.length, sends.length], [0, 1]);

  process.env.WAKA_BILLING = "0";
  await deliver(post());
  assert.deepEqual([decisions.length, sends.length, await charges()], [1, 2, []], "without billing every post is checked and none is charged");

  process.env.WAKA_BILLING = "1";
  await starter(true);
  await deliver(post());
  assert.deepEqual([decisions.length, sends.length, (await charges()).length], [2, 3, 1], "starter credits that were earned but not granted yet count");
});
