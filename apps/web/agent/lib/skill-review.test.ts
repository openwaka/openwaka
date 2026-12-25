import assert from "node:assert/strict";
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, ObjectFileSystem, tables } from "@waka/db";
import { dropTestUsers } from "@waka/db/testing";
import { eq, like } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import type { TeamsMessageActivity } from "eve/channels/teams";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { submitSkillDraft, type SubmissionChannel } from "../../lib/api/skill-submissions";
import { readSkillUpload } from "../../lib/api/skill-upload";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { SKILL_REVIEW_COPY } from "../../lib/skill-review-copy";
import { readTeamsSettings } from "../../lib/teams-config";
import { skillReviewId } from "../../lib/web-chat";
import skillReview from "../channels/skill-review";
import slack from "../channels/slack";
import { recordWindowClosedStatuses } from "./scheduled-delivery";
import { announceSkillSubmission, skillCards } from "./skill-review";
import { submitTeamsSkill } from "./skill-review-teams";
import { slackWorkspace } from "./slack-room-fixture";
import { installedTeamsHandle } from "./teams-directory";
import { connectorFetch } from "./teams-messaging";
import { loadWebChannel, loadWhatsappChannel } from "./web-channel-fixture";

after(() => db.$client.end());

function handler(channel: { routes: readonly { method: string; transport?: string }[] }, method: string) {
  const route = channel.routes.find(entry => entry.method === method) as unknown as { handler(request: Request, args: RouteHandlerArgs<never>): Promise<Response> };
  return route.handler;
}
const webhook = handler(slack, "POST");
const secret = "fixture-secret";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cards are read by path
type Json = Record<string, any>;
type Call = { operation: string; body: Json };

/** A team where Lin submits, Ada is an admin in Slack, Grace is an admin in Teams and Hugo is an admin who uses neither. */
async function fixture(t: TestContext) {
  const lin = randomUUID(), grace = randomUUID(), hugo = randomUUID();
  const email = (id: string) => id + "@example.test";
  const f = await slackWorkspace(t, { ULIN: email(lin) });
  const { orgId, userId: ada } = f;
  const tenantId = randomUUID(), connectionId = randomUUID(), dm = "direct-" + randomUUID();
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  Object.assign(process.env, {
    SLACK_SIGNING_SECRET: secret, WAKA_BILLING: "0", BETTER_AUTH_URL: "https://waka.example.test", RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "mail.example.test",
    WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(), TEAMS_TENANT_ID: tenantId, MICROSOFT_TENANT_ID: randomUUID(),
  });
  const people = [[lin, "Lin", "member", "zh"], [grace, "Grace", "admin", "de"], [hugo, "Hugo", "admin", "en"]] as const;
  await db.insert(tables.user).values(people.map(([id, name, , locale]) => ({ id, name, email: email(id), emailVerified: true, locale })));
  t.after(() => dropTestUsers([lin, grace, hugo]));
  const memberId = (userId: string) => `m-${orgId}-${userId}`;
  await db.insert(tables.member).values(people.map(([id, , role]) => ({ id: memberId(id), organizationId: orgId, userId: id, role })));
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await db.update(tables.user).set({ name: "Ada" }).where(eq(tables.user.id, ada));
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenantId, botId: "bot", serviceUrl });
  const from = { id: "grace-teams", aadObjectId: randomUUID(), tenantId, userRole: "member", email: email(grace), userPrincipalName: email(grace) };
  await db.insert(tables.chat).values({
    organizationId: orgId, platform: "teams", chatType: "p2p", threadRootId: memberId(grace), channelId: JSON.stringify({
      teamsConnectionId: connectionId, teamsTenantId: tenantId, teamsUserId: from.id, teamsAadObjectId: from.aadObjectId,
      teamsConversationType: "personal", teamsConversationId: dm, teamsReplyToId: "",
    }),
  });
  setSessionResolverForTests(async request => request.headers.get("x-user"));
  t.after(() => setSessionResolverForTests());
  t.after(() => db.delete(tables.chatStateCache).where(like(tables.chatStateCache.keyPrefix, "openwaka:skill-card:%")));

  const web = await loadWebChannel();
  /** What Slack answers instead, by operation. */
  const slackAnswers: Record<string, () => Response> = {};
  const slackCalls: Call[] = [], teamsCalls: Call[] = [], emails: { to: string[]; subject: string; text: string }[] = [];
  const passed = globalThis.fetch;
  let serial = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "api.resend.com") {
      emails.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "sent" });
    }
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (url.hostname === "smba.trafficmanager.net") {
      if (url.pathname.endsWith("/members/" + from.id)) return Response.json(from);
      if (url.pathname.endsWith("/pagedmembers")) return Response.json({ members: [from] });
      if (url.pathname.endsWith("/members")) return Response.json([from]);
      teamsCalls.push({ operation: `${init!.method} ${url.pathname.split("/activities")[1]}`, body: JSON.parse(String(init!.body)) });
      return Response.json({ id: "activity-" + ++serial });
    }
    const operation = url.pathname.split("/").at(-1)!;
    if (url.hostname !== "slack.com" || !/^(?:chat|views|conversations\.open)/.test(operation)) return passed(input, init);
    const raw = String(init?.body);
    const body: Json = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    for (const key of ["blocks", "view"]) if (typeof body[key] === "string") body[key] = JSON.parse(body[key]);
    slackCalls.push({ operation, body });
    if (slackAnswers[operation]) return slackAnswers[operation]();
    if (operation.startsWith("views.")) return Response.json({ ok: true, view: { id: "V1" } });
    if (operation === "conversations.open") return Response.json({ ok: true, channel: { id: "D" + body.users } });
    return Response.json({ ok: true, channel: /^[UW]/.test(body.channel) ? "D" + body.channel : body.channel, ts: `${++serial}.1` });
  });

  const actor = { organizationId: orgId, userId: lin, role: "member" };
  async function submit(body = "Start with sales.", { name = "weekly-report", files = {}, channel = "slack" as SubmissionChannel } = {}) {
    const all = { "SKILL.md": `---\nname: ${name}\ndescription: How we write it.\n---\n\n${body}\n`, ...files } as Record<string, string>;
    const read = await readSkillUpload({ files: Object.entries(all).map(([path, text]) => ({ path, size: Buffer.byteLength(text), read: async () => Buffer.from(text) })) });
    assert.ok(read.ok);
    const { id, replaced } = await submitSkillDraft(actor, channel, read.upload, workspaceBlobStore());
    return { id, admins: await announceSkillSubmission(actor, id, replaced) };
  }
  /** What the web page reads from someone's chat. */
  async function chat(userId: string) {
    const response = await handler(web, "GET")(new Request("http://localhost/eve/v1/web", { headers: { "x-user": userId } }), {} as never);
    const { messages } = await response.json() as { messages: { parts: { text: string }[] }[] };
    return messages.map(message => message.parts[0]!.text);
  }
  /** The web page's Publish and Return. */
  async function decideOnWeb(userId: string | null, body: Json) {
    const tasks: Promise<unknown>[] = [];
    const response = await handler(skillReview, "POST")(new Request("http://localhost/eve/v1/skill-review", {
      method: "POST", headers: { "content-type": "application/json", ...(userId && { "x-user": userId }) }, body: JSON.stringify(body),
    }), { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as never);
    await Promise.all(tasks);
    return { status: response.status, body: await response.json() as Json };
  }
  /** A signed Slack request, with everything it leaves running finished. */
  async function send(payload: Json) {
    const body = new URLSearchParams({ payload: JSON.stringify({ api_app_id: "AAPP", team: { id: f.room && teamOf() }, user: { id: "USENDER" }, ...payload }) }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const tasks: Promise<unknown>[] = [];
    const response = await webhook(new Request("http://localhost/eve/v1/slack", { method: "POST", body, headers: {
      "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp,
      "x-slack-signature": "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex"),
    } }), { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as RouteHandlerArgs<never>);
    for (let done = 0; done < tasks.length;) done += (await Promise.all(tasks.slice(done))).length;
    return response;
  }
  const link = await db.query.slackConnection.findFirst({ where: { organizationId: orgId } });
  const teamOf = () => link!.slackTeamId;
  const slackCard = () => slackCalls.findLast(call => call.operation === "chat.postMessage" && call.body.channel === "USENDER")!.body;
  const slackButton = (action: string) => slackCard().blocks.flatMap((block: Json) => block.elements ?? []).find((button: Json) => button.action_id?.startsWith(action));
  const click = (action: string, user = "USENDER", button = slackButton(action)) => send({
    type: "block_actions", trigger_id: "trigger", user: { id: user }, channel: { id: "DUSENDER" }, message: { ts: "9.1" }, actions: [{ action_id: button.action_id, value: button.value }],
  });
  const sendReason = (id: string, reason: string | null, user = "USENDER") => send({
    type: "view_submission", user: { id: user },
    view: { callback_id: "waka_skill_return_reason", private_metadata: JSON.stringify({ id }), state: { values: { reason: { reason: { value: reason } } } } },
  });
  const teams = installedTeamsHandle(readTeamsSettings()!, { tenantId, serviceUrl, conversationType: "personal", conversationId: dm, bot: { id: "bot" }, triggeringUser: from }, new AbortController().signal, connectorFetch);
  const teamsCard = (call = teamsCalls.findLast(({ operation }) => operation === "POST ")!) => call.body.attachments[0].content as Json;
  async function answerTeams(value: Json, change: Json = {}) {
    const card = (await skillCards(value.wakaSkill)).find(item => item.platform === "teams");
    const tasks: Promise<unknown>[] = [];
    const activity = { id: randomUUID(), raw: { channelId: "msteams", from }, scope: "personal", conversation: { id: dm, conversationType: "personal" }, recipient: { id: "bot" },
      from, tenantId, serviceUrl, replyToId: card?.platform === "teams" ? card.activityId : "none", value, ...change } as unknown as TeamsMessageActivity;
    const handled = await submitTeamsSkill(activity, teams, task => tasks.push(task));
    await Promise.all(tasks);
    return handled;
  }
  const status = async (id: string) => (await db.query.skillSubmission.findFirst({ where: { id }, columns: { status: true, returnReason: true, decidedByUserId: true } }))!;
  const published = (name = "weekly-report") => new ObjectFileSystem({ scope: { kind: "org", organizationId: orgId }, blobs: workspaceBlobStore() }).readFile(`/skills/${name}/SKILL.md`).catch(() => null);
  return { f, orgId, ada, lin, grace, hugo, slackAnswers, slackCalls, teamsCalls, emails, submit, chat, decideOnWeb, click, sendReason, slackCard, slackButton, teamsCard, answerTeams, status, published };
}

const textOf = (value: unknown) => JSON.stringify(value);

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

test("a member Waka cannot reach on their channel reads the decision in web chat and by email", async t => {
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
