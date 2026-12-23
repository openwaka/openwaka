import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db, LocalDirBlobStore, publishDoc, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { coverCandidate, coverQuestion, coverReply, detectOutOfOfficeStatus, observeSlackMessage, sendCoverRecap } from "./slack-cover";
import { proactiveTeam } from "./proactive-fixture";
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
