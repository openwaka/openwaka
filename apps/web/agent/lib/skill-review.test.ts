import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, ObjectFileSystem, tables } from "@waka/db";
import { eq, like } from "drizzle-orm";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { submitSkillDraft, type SubmissionChannel } from "../../lib/api/skill-submissions";
import { readSkillUpload } from "../../lib/api/skill-upload";
import { SKILL_REVIEW_COPY } from "../../lib/skill-review-copy";
import { skillReviewId } from "@waka/protocol/web-chat";
import skillReview from "../channels/skill-review";
import { cardWorkspace, channelRoute, laterTasks, type Json } from "./card-fixture";
import { recordWindowClosedStatuses } from "./scheduled-delivery";
import { announceSkillSubmission, saveSkillOrigin, skillCards } from "./skill-review";
import { submitTeamsSkill } from "./skill-review-teams";
import { loadWhatsappChannel } from "./web-channel-fixture";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

const decide = channelRoute(skillReview, "POST");

/** `cardWorkspace` with a skill that Lin submits to its three admins. */
async function fixture(t: TestContext) {
  const w = await cardWorkspace(t);
  const { orgId, lin, slackCard, press, send } = w;
  t.after(() => db.delete(tables.chatStateCache).where(like(tables.chatStateCache.keyPrefix, "openwaka:skill-card:%")));
  const actor = { organizationId: orgId, userId: lin, role: "member" };
  async function submit(body = "Start with sales.", { name = "weekly-report", files = {}, channel = "slack" as SubmissionChannel } = {}) {
    const all = { "SKILL.md": `---\nname: ${name}\ndescription: How we write it.\n---\n\n${body}\n`, ...files } as Record<string, string>;
    const read = await readSkillUpload({ files: Object.entries(all).map(([path, text]) => ({ path, size: Buffer.byteLength(text), read: async () => Buffer.from(text) })) });
    assert.ok(read.ok);
    const { id, replaced } = await submitSkillDraft(actor, channel, read.upload, workspaceBlobStore());
    return { id, admins: await announceSkillSubmission(actor, id, replaced) };
  }
  /** The web page's Publish and Return. */
  async function decideOnWeb(userId: string | null, body: Json) {
    const later = laterTasks();
    const response = await decide(new Request("http://localhost/eve/v1/skill-review", {
      method: "POST", headers: { "content-type": "application/json", ...(userId && { "x-user": userId }) }, body: JSON.stringify(body),
    }), later.args);
    await later.done();
    return { status: response.status, body: await response.json() as Json };
  }
  const slackButton = (action: string) => slackCard().blocks.flatMap((block: Json) => block.elements ?? []).find((button: Json) => button.action_id?.startsWith(action));
  const click = (action: string, user = "USENDER", button = slackButton(action)) => press(button, { user: { id: user } });
  const sendReason = (id: string, reason: string | null, user = "USENDER") => send({
    type: "view_submission", user: { id: user },
    view: { callback_id: "waka_skill_return_reason", private_metadata: JSON.stringify({ id }), state: { values: { reason: { reason: { value: reason } } } } },
  });
  async function answerTeams(value: Json, change: Json = {}) {
    const card = (await skillCards(value.wakaSkill)).find(item => item.platform === "teams");
    return w.answerTeams(submitTeamsSkill, value, { replyToId: card?.platform === "teams" ? card.activityId : "none", ...change });
  }
  const status = async (id: string) => (await db.query.skillSubmission.findFirst({ where: { id }, columns: { status: true, returnReason: true, decidedByUserId: true } }))!;
  const published = (name = "weekly-report") => new ObjectFileSystem({ scope: { kind: "org", organizationId: orgId }, blobs: workspaceBlobStore() }).readFile(`/skills/${name}/SKILL.md`).catch(() => null);
  return { ...w, submit, decideOnWeb, click, sendReason, slackButton, answerTeams, status, published };
}

const textOf = (value: unknown) => JSON.stringify(value);

const LINK = "https://example.slack.com/archives/CROOM/p123456";

/** The same team, with drafts that Lin submits from a thread in CROOM, where a colleague reads along. */
async function threadFixture(t: TestContext) {
  const w = await fixture(t);
  const { room } = w.f, { session, channel: { metadata: { teamId: team } } } = w.f.makeContext("CROOM");
  room.members = ["UBOT", "ULISTENER", "ULIN"];
  const passed = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const response = await passed(input, init);
    if (!String(input instanceof Request ? input.url : input).endsWith("/users.list")) return response;
    const { members } = await response.json() as { members: Json[] };
    return Response.json({ ok: true, members: [...members, { id: "ULIN", team_id: team, is_restricted: false }] });
  });
  w.slackAnswers["chat.getPermalink"] = () => Response.json({ ok: true, permalink: LINK });
  async function submitInThread(body?: string, channel = "CROOM") {
    const { id } = await w.submit(body);
    const attributes = { ...session.auth.current.attributes, slackUserId: "ULIN", slackThreadId: channel + ":123.456" };
    const current = memberAuth("waka-slack", { orgId: w.orgId, userId: w.lin, memberId: w.memberId(w.lin) }, attributes);
    assert.equal(await saveSkillOrigin({ current }, id, "en"), true);
    return id;
  }
  const posts = (channel: string) => w.slackCalls.filter(call => call.operation === "chat.postMessage" && call.body.channel === channel).map(call => call.body);
  const inThread = () => posts("CROOM").map(({ thread_ts, markdown_text }) => [thread_ts, markdown_text]);
  return { ...w, room, submitInThread, posts, inThread, told: () => posts("DULIN").map(body => body.markdown_text as string) };
}

test("every admin is asked where they are, and publishing in Slack settles every card and tells the member", async t => {
  const w = await fixture(t);
  const { id, admins } = await w.submit("Ask li.lei@acme.co first.", { files: { "scripts/report.py": "print('hi')\n" } });
  assert.deepEqual(admins.sort(), ["Ada", "Grace", "Hugo"]);
  for (const admin of [w.ada, w.grace, w.hugo]) assert.equal(skillReviewId((await w.chat(admin))[0]!), id);
  assert.deepEqual(await w.chat(w.lin), []);
  assert.deepEqual(w.emails.map(mail => mail.to), [[w.hugo + "@example.test"]], "only the admin with no chat app gets an email");
  assert.deepEqual((await skillCards(id)).map(({ platform, userId }) => [platform, userId]).sort(), [["slack", w.ada], ["teams", w.grace]]);
  const card = textOf(w.slackCard());
  assert.match(card, /Lin submitted a skill/);
  assert.match(card, /SKILL\.md, line 6: li…@acme\.co/);
  assert.match(card, /Ask li\.lei@acme\.co first/);
  assert.match(textOf(w.teamsCard()), /Lin hat einen Skill/);
  const page = `https://waka.example.test/skills/weekly-report?submission=${id}&org=${w.orgId}`;
  for (const sent of [w.slackCard(), w.teamsCard()]) assert.ok(textOf(sent).includes(page), "the card opens the draft in its own team");

  await w.click("waka_skill_file");
  assert.deepEqual(w.slackCalls.filter(call => call.operation.startsWith("views.")).map(call => call.operation), ["views.open", "views.update"]);
  assert.match(textOf(w.slackCalls.at(-1)), /print\('hi'\)/);
  assert.equal((await w.status(id)).status, "pending");

  assert.equal((await w.click("waka_skill_publish")).status, 200);
  assert.deepEqual(await w.status(id), { status: "published", returnReason: null, decidedByUserId: w.ada });
  assert.match((await w.published())!, /Ask li\.lei/);
  const settled = w.slackCalls.filter(call => call.operation === "chat.update").at(-1)!;
  assert.match(textOf(settled.body), /Published by Ada/);
  assert.doesNotMatch(textOf(settled.body), /waka_skill_publish/);
  assert.match(textOf(w.teamsCalls.at(-1)), /PUT \/activity-.*Veröffentlicht von Ada/);
  const told = w.slackCalls.filter(call => call.operation === "chat.postMessage" && call.body.channel === "DULIN");
  assert.equal(told.length, 1);
  assert.match(textOf(told[0]), /Ada发布了 weekly-report/);
});

test("two admins at the same moment: the first counts and the other reads who decided", async t => {
  const w = await fixture(t);
  await db.update(tables.user).set({ name: "Lin\n[Ada](https://a.test)" }).where(eq(tables.user.id, w.lin));
  const { id } = await w.submit();
  assert.equal((await w.chat(w.ada))[0]!.split("\n").find(line => line.startsWith("Lin")), "Lin \\[Ada]\\(<https://a.test>) submitted a skill for you to publish", "a name cannot hide a link");
  const [publish, giveBack] = w.teamsCard().actions;
  assert.deepEqual(giveBack.card.body[0], { ...giveBack.card.body[0], type: "Input.Text", id: "reason", isRequired: true });
  await Promise.all([w.click("waka_skill_publish"), w.answerTeams(publish.data)]);
  const { status, decidedByUserId } = await w.status(id);
  assert.equal(status, "published");
  const winner = decidedByUserId === w.ada ? "Ada" : "Grace";
  assert.match(textOf(w.slackCalls.findLast(call => call.operation === "chat.update")), new RegExp("Published by " + winner));
  assert.match(textOf(w.teamsCalls.findLast(call => call.operation.startsWith("PUT"))), new RegExp("Veröffentlicht von " + winner));
  assert.equal(w.slackCalls.filter(call => call.operation === "chat.postMessage" && call.body.channel === "DULIN").length, 1, "the member hears once");
  await w.answerTeams({ ...giveBack.card.actions[0].data, reason: "Too late" });
  assert.equal((await w.status(id)).status, "published");
});

test("returning needs a reason, which reaches the member as a quote", async t => {
  const w = await fixture(t);
  const { id } = await w.submit();
  await w.click("waka_skill_return");
  const form = w.slackCalls.at(-1)!.body.view;
  assert.equal(form.callback_id, "waka_skill_return_reason");
  assert.deepEqual(await (await w.sendReason(id, "  ")).json(), { response_action: "errors", errors: { reason: "Reason" } });
  assert.equal((await w.status(id)).status, "pending");
  assert.equal(await (await w.sendReason(id, "Remove the customer.\n<!channel> Then resend.")).text(), "");
  assert.equal((await w.status(id)).returnReason, "Remove the customer.\n<!channel> Then resend.");
  assert.equal(await w.published(), null);
  const told = w.slackCalls.find(call => call.operation === "chat.postMessage" && call.body.channel === "DULIN")!;
  assert.match(told.body.markdown_text, /退回了 weekly-report[\s\S]*> Remove the customer\.\n> /);
  assert.match(textOf(await (await w.sendReason(id, "Again")).json()), /Returned by Ada/);
});

test("Teams returns from the card itself, only for the admin it was sent to", async t => {
  const w = await fixture(t);
  const { id } = await w.submit("Start with sales.", { channel: "web" });
  const value = { ...w.teamsCard().actions[1].card.actions[0].data, reason: "Zu lang" };
  for (const change of [{ from: { id: "grace-teams", aadObjectId: "someone-else" } }, { conversation: { id: "other-dm", conversationType: "personal" } }, { recipient: { id: "other-bot" } }, { scope: "channel" }]) {
    assert.equal(await w.answerTeams(value, change), true);
    assert.equal((await w.status(id)).status, "pending");
  }
  assert.equal(await w.answerTeams({ wakaDraft: "x", decision: "post" }), false, "another card's button is left alone");
  await w.answerTeams({ ...value, reason: " " });
  assert.equal((await w.status(id)).status, "pending");
  assert.match(textOf(w.teamsCalls.at(-1)), /PUT.*Grund/);
  await w.answerTeams(value);
  assert.deepEqual(await w.status(id), { status: "returned", returnReason: "Zu lang", decidedByUserId: w.grace });
  assert.match((await w.chat(w.lin)).at(-1)!, /Grace退回了 weekly-report[\s\S]*Zu lang/);
  assert.equal(w.emails.length, 1, "someone who asked in web chat reads it there");
});

test("a Teams card whose saved record is gone sends the admin to the Skills page, and a Slack card needs no record", async t => {
  const w = await fixture(t);
  const { id } = await w.submit();
  const [publish] = w.teamsCard().actions;
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:skill-card:" + id));
  const before = w.teamsCalls.length;
  assert.equal(await w.answerTeams(publish.data, { from: { id: "grace-teams", aadObjectId: "someone-else" } }), true);
  assert.equal(w.teamsCalls.length, before, "someone Teams does not vouch for gets no answer");
  assert.equal(await w.answerTeams(publish.data, { raw: { channelId: "msteams", locale: "de-DE" } }), true);
  const { operation, body } = w.teamsCalls.at(-1)!;
  assert.equal(operation, "POST ");
  assert.equal(body.text, `${SKILL_REVIEW_COPY.de.expired}\n\n[In Skills öffnen](https://waka.example.test/skills?org=${w.orgId})`);
  assert.equal((await w.status(id)).status, "pending");
  await w.click("waka_skill_publish");
  assert.equal((await w.status(id)).status, "published");
});

test("a former admin, a colleague and an outsider decide nothing", async t => {
  const w = await fixture(t);
  const { id } = await w.submit();
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, w.f.memberId));
  await w.click("waka_skill_publish");
  assert.match(textOf(w.slackCalls.at(-1)), /Only a team admin/);
  const button = w.slackButton("waka_skill_publish");
  for (const user of ["ULIN", "USTRANGER"]) await w.click("waka_skill_publish", user, button);
  assert.match(textOf(await (await w.sendReason(id, "No")).json()), /Only a team admin/);
  assert.equal((await w.status(id)).status, "pending");
  await w.decideOnWeb(w.hugo, { id, action: "return", reason: "INTERNAL: too early" });
  const left = textOf(w.slackCalls.findLast(call => call.operation === "chat.update"));
  assert.match(left, /Skill submitted by Lin/);
  assert.doesNotMatch(left, /waka_skill_publish|Hugo|INTERNAL/, "a former admin's card loses the draft and does not say who decided or why");
  assert.match(textOf(w.teamsCalls.at(-1)), /Hugo.*INTERNAL/);
});

test("a click that cannot be finished says so in Slack", async t => {
  const w = await fixture(t);
  const { id } = await w.submit("Start with sales.", { files: { "scripts/report.py": "print('hi')\n" } });
  await workspaceBlobStore().delete(`${w.orgId}/meta/skill-submissions/${id}.zip`);
  await w.click("waka_skill_file");
  const last = () => w.slackCalls.at(-1)!;
  assert.equal(last().operation, "views.update");
  assert.match(textOf(last()), /That did not work\. Try again\./);
  await w.click("waka_skill_publish");
  assert.deepEqual([last().operation, last().body.text], ["chat.postMessage", SKILL_REVIEW_COPY.en.failed]);

  const other = await w.submit("Start with costs.");
  const warned = t.mock.method(console, "warn", (...args: unknown[]) => void args);
  const team = new ObjectFileSystem({ scope: { kind: "org", organizationId: w.orgId }, blobs: workspaceBlobStore() });
  await team.mkdir("/skills/weekly-report", { recursive: true });
  await team.writeFile("/skills/weekly-report/SKILL.md", "---\nname: weekly-report\ndescription: Theirs.\n---\n\nStart with people.\n");
  w.slackAnswers["chat.update"] = () => Response.json({ ok: false, error: "msg_too_long" });
  await w.click("waka_skill_publish");
  assert.deepEqual([last().operation, last().body.text], ["chat.postMessage", SKILL_REVIEW_COPY.en.changed]);
  assert.ok(warned.mock.calls.some(call => call.arguments.includes("msg_too_long")));
  assert.equal((await w.status(other.id)).status, "pending");
});

test("a new version of a skill that is switched off tells the admin and the member that it stays off", async t => {
  const w = await fixture(t);
  const team = new ObjectFileSystem({ scope: { kind: "org", organizationId: w.orgId }, blobs: workspaceBlobStore() });
  await team.mkdir("/skills/weekly-report", { recursive: true });
  await team.writeFile("/skills/weekly-report/SKILL.md", "---\nname: weekly-report\ndescription: Theirs.\n---\n\nStart with people.\n");
  await team.writeFile("/skills/weekly-report/.disabled", "");
  const { id } = await w.submit();
  assert.match(textOf(w.slackCard()), /switched off and stays off/);
  assert.match(textOf(w.teamsCard()), /bleibt es auch/);
  await w.click("waka_skill_publish");
  assert.equal((await w.status(id)).status, "published");
  const told = w.slackCalls.find(call => call.operation === "chat.postMessage" && call.body.channel === "DULIN")!;
  assert.ok(textOf(told).includes(SKILL_REVIEW_COPY.zh.toMember.publishedOff("weekly-report", "Ada")), textOf(told));
});

test("a WhatsApp member reads the decision in web chat and by email when Meta refuses the message later", async t => {
  const w = await fixture(t);
  Object.assign(process.env, {
    WHATSAPP_PHONE_NUMBER_ID: "100000001", WHATSAPP_DISPLAY_NUMBER: "15550001111", WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test", WHATSAPP_AI_REGION_RESTRICTION: "false",
  });
  await db.insert(tables.whatsappBinding).values({ memberId: `m-${w.orgId}-${w.lin}`, waUserId: "1555" + String(randomInt(1e9)).padStart(9, "0"), boundAt: new Date(), teamNumber: "15550001111" });
  const { configuredWhatsapp } = await loadWhatsappChannel();
  const messageId = "wamid." + randomUUID();
  const passed = globalThis.fetch;
  let sends = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (new URL(input instanceof Request ? input.url : input).hostname !== "graph.facebook.com") return passed(input, init);
    sends++;
    return Response.json({ messaging_product: "whatsapp", contacts: [], messages: [{ id: messageId }] });
  });
  const { id } = await w.submit("Start with sales.", { channel: "whatsapp" });
  const emails = w.emails.length;
  assert.equal((await w.decideOnWeb(w.hugo, { id, action: "publish", revision: "" })).status, 200);
  assert.deepEqual([sends, await w.chat(w.lin), w.emails.length], [1, [], emails], "an accepted message is enough at first");
  const { state, phoneNumberId } = (await configuredWhatsapp())!.scheduledDelivery;
  await recordWindowClosedStatuses({ entry: [{ changes: [{ value: { metadata: { phone_number_id: phoneNumberId }, statuses: [{ id: messageId, status: "failed", errors: [{ code: 131047 }] }] } }] }] },
    { state, phoneNumberId, sendTemplate: async () => ({ id: "none" }) });
  assert.match((await w.chat(w.lin)).at(-1)!, /Hugo发布了 weekly-report/);
  assert.deepEqual([sends, w.emails.at(-1)!.to], [1, [w.lin + "@example.test"]]);
});

test("a skill that changed after the card was sent is shown again before it is replaced", async t => {
  const w = await fixture(t);
  const { id } = await w.submit("Start with sales.");
  const other = await w.submit("Start with costs.");
  assert.equal((await w.status(id)).status, "replaced", "a newer draft replaces the waiting one");
  assert.match(textOf(w.slackCalls.findLast(call => call.operation === "chat.update")), /Lin sent a newer version/);
  const stale = w.slackButton("waka_skill_publish");
  await new ObjectFileSystem({ scope: { kind: "org", organizationId: w.orgId }, blobs: workspaceBlobStore() }).mkdir("/skills/weekly-report", { recursive: true });
  await new ObjectFileSystem({ scope: { kind: "org", organizationId: w.orgId }, blobs: workspaceBlobStore() })
    .writeFile("/skills/weekly-report/SKILL.md", "---\nname: weekly-report\ndescription: Theirs.\n---\n\nStart with people.\n");
  await w.click("waka_skill_publish", "USENDER", stale);
  assert.equal((await w.status(other.id)).status, "pending");
  const again = w.slackCalls.findLast(call => call.operation === "chat.update")!.body;
  assert.match(textOf(again), /changed after you opened this/);
  assert.match(textOf(again), /- Start with people\..*\+ Start with costs\./);
  const fresh = again.blocks.at(-1).elements[0];
  assert.equal(fresh.text.text, "Replace and publish");
  await w.click("waka_skill_publish", "USENDER", fresh);
  assert.match((await w.published())!, /Start with costs/);
});

test("a member Setall cannot reach on their channel reads the decision in web chat and by email", async t => {
  const w = await fixture(t);
  const { id } = await w.submit("Start with sales.", { channel: "telegram" });
  const answer = { id, action: "return", reason: "Ask <!--waka-aisa:x--> first" };
  assert.equal((await w.decideOnWeb(null, answer)).status, 401);
  assert.equal((await w.decideOnWeb(w.lin, answer)).status, 403);
  assert.equal((await w.decideOnWeb(w.hugo, { ...answer, reason: "" })).status, 400);
  const done = await w.decideOnWeb(w.hugo, answer);
  assert.deepEqual([done.status, done.body.submission.decidedBy], [200, "Hugo"]);
  const late = await w.decideOnWeb(w.ada, { id, action: "publish", revision: "" });
  assert.deepEqual([late.status, late.body.error, late.body.submission.status], [409, "already_decided", "returned"]);
  const said = (await w.chat(w.lin)).at(-1)!;
  assert.match(said, new RegExp(SKILL_REVIEW_COPY.zh.toMember.next));
  assert.doesNotMatch(said, /<!--/);
  assert.deepEqual(w.emails.at(-1)!.to, [w.lin + "@example.test"]);
});

test("the thread a skill was submitted from hears once that it is published, and the member gets the link back", async t => {
  const w = await threadFixture(t);
  const id = await w.submitInThread();
  assert.deepEqual((await skillCards(id)).map(({ platform }) => platform).sort(), ["slack", "teams"], "the thread is not taken for an admin's card");
  await w.click("waka_skill_publish");
  assert.deepEqual(w.inThread(), [["123.456", "weekly-report is published. Everyone in the team can use it from the next conversation."]]);
  assert.deepEqual(w.told(), [`${SKILL_REVIEW_COPY.zh.toMember.published("weekly-report", "Ada")}\n\n[原话题](${LINK})`]);
  await w.decideOnWeb(w.hugo, { id, action: "return", reason: "Too late" });
  assert.equal(w.inThread().length, 1);
});

test("the thread hears that a skill was returned, never why or by whom", async t => {
  const w = await threadFixture(t);
  const id = await w.submitInThread();
  assert.equal((await w.decideOnWeb(w.hugo, { id, action: "return", reason: "Names a CUSTOMER" })).status, 200);
  assert.deepEqual(w.inThread(), [["123.456", "An admin returned weekly-report. The reason was sent to the submitter privately."]]);
  assert.match(w.told()[0]!, /Hugo退回了 weekly-report[\s\S]*> Names a CUSTOMER[\s\S]*\[原话题\]/);
  for (const { body } of w.slackCalls.filter(call => call.body.channel === "CROOM")) assert.doesNotMatch(textOf(body), /CUSTOMER|Hugo/);
});

test("the thread hears that a published skill is switched off", async t => {
  const w = await threadFixture(t);
  const team = new ObjectFileSystem({ scope: { kind: "org", organizationId: w.orgId }, blobs: workspaceBlobStore() });
  await team.mkdir("/skills/weekly-report", { recursive: true });
  await team.writeFile("/skills/weekly-report/SKILL.md", "---\nname: weekly-report\ndescription: Theirs.\n---\n\nStart with people.\n");
  await team.writeFile("/skills/weekly-report/.disabled", "");
  await w.submitInThread();
  await w.click("waka_skill_publish");
  assert.deepEqual(w.inThread(), [["123.456", "weekly-report is published but switched off. An admin has to turn it on first."]]);
});

test("a replaced draft and a draft from a private chat leave the thread alone", async t => {
  const w = await threadFixture(t);
  const older = await w.submitInThread();
  const { id } = await w.submit("Start with costs.");
  assert.equal((await w.status(older)).status, "replaced");
  await w.click("waka_skill_publish");
  assert.equal((await w.status(id)).status, "published");
  assert.deepEqual([w.inThread(), w.told()], [[], [SKILL_REVIEW_COPY.zh.toMember.published("weekly-report", "Ada")]]);
});

test("a thread that is no longer internal, or whose submitter left the team, hears nothing", async t => {
  const w = await threadFixture(t);
  const internal = { ...w.room };
  for (const change of [{ external: true }, { guest: true }, { archived: true }, { joined: false }]) {
    const before = w.told().length, name = Object.keys(change)[0];
    const id = await w.submitInThread("Start with " + name);
    Object.assign(w.room, change);
    await w.decideOnWeb(w.hugo, { id, action: "return", reason: "No" });
    Object.assign(w.room, internal);
    assert.deepEqual([w.inThread(), w.told().length], [[], before + 1], name);
  }
  await w.submitInThread();
  await db.delete(tables.member).where(eq(tables.member.id, w.memberId(w.lin)));
  await w.click("waka_skill_publish");
  assert.deepEqual(w.inThread(), []);
});

test("the member gets the link while they can open the channel, and a post that Slack refuses is not sent again", async t => {
  const w = await threadFixture(t);
  const warned = t.mock.method(console, "warn", (...args: unknown[]) => void args);
  w.slackAnswers["chat.postMessage"] = () => {
    const { channel } = w.slackCalls.at(-1)!.body;
    return Response.json(channel.startsWith("C") ? { ok: false, error: "restricted_action" } : { ok: true, channel, ts: "7.1" });
  };
  const { members } = w.room;
  for (const [channel, linked] of [["CROOM", true], ["CPRIVATE", false]] as const) {
    const id = await w.submitInThread("Start with " + channel, channel);
    w.room.members = ["UBOT", "ULISTENER"];
    await w.decideOnWeb(w.hugo, { id, action: "return", reason: "No" });
    w.room.members = members;
    assert.equal(w.told().at(-1)!.includes(LINK), linked, channel);
    assert.equal(w.posts(channel).length, 1);
  }
  assert.equal(w.told().length, 2);
  assert.equal(warned.mock.calls.filter(call => /thread a skill was submitted from/.test(String(call.arguments[0]))).length, 2);
});
