import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { db, DOC_REQUEST_PREFIX, DOC_REQUEST_SENT_PREFIX, docDataConfirmation, listDocAccessMembers, mergeMember, publishDoc, tables, transaction } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";

import { claimDocRequest, decideDocRequest, listSentDocRequests } from "../../lib/api/doc-access-requests";
import { DOC_ACCESS_COPY, docAccessText } from "@waka/protocol/doc-access-copy";
import { LOCALES } from "../../lib/locale";
import { docAccessMessage, WEB_CHAT_INTRO } from "@waka/protocol/web-chat";
import docAccess from "../channels/doc-access";
import { cardWorkspace, channelRoute, laterTasks, type Json } from "./card-fixture";
import { submitTeamsDocAccess } from "./doc-access";
import { placeholderEmail } from "./slack-member";
import { microsoftAccountId } from "./teams-member";
import { loadImessageChannel, loadWebChannel, loadWhatsappChannel } from "./web-channel-fixture";

after(() => db.$client.end());

const REQUEST = "/eve/v1/doc-access/request", DECISION = "/eve/v1/doc-access/decision";
const textOf = (value: unknown) => JSON.stringify(value);

function send(path: string, userId: string | null, body: unknown, type = "application/json") {
  const later = laterTasks();
  const response = channelRoute(docAccess, "POST", path)(new Request("http://localhost" + path, {
    method: "POST", headers: { "content-type": type, ...(userId && { "x-user": userId }) }, body: JSON.stringify(body),
  }), later.args);
  return { response, done: later.done };
}

/** Lin asks to open Docs of the people in `cardWorkspace`. */
async function fixture(t: TestContext) {
  const w = await cardWorkspace(t);
  const lin = w.memberId(w.lin);
  async function publish(userId: string, title = "Q3 plan", visibility: "specific" | "team" = "specific", organizationId = w.orgId) {
    const html = Buffer.from("<!doctype html><html><head><title>T</title></head><body>Plan</body></html>");
    const { doc } = await publishDoc({ actor: { organizationId, userId }, blobs: new MemoryBlobStore(), title, source: html, bytes: html, assets: [], sourceFormat: "html", visibility });
    return doc.id;
  }
  async function ask(docId: string, userId = w.lin) {
    const { response, done } = send(REQUEST, userId, { docId });
    const { status } = await response;
    await done();
    return status;
  }
  async function decide(userId: string | null, docId: string, decision: "allow" | "decline", memberId = lin) {
    const { response, done } = send(DECISION, userId, { docId, memberId, decision });
    const { status, ...answer } = await response.then(async found => ({ status: found.status, body: await found.json() as Json }));
    await done();
    return { status, body: answer.body };
  }
  async function look(userId: string | null, docId: string, memberId = lin) {
    const response = await channelRoute(docAccess, "GET", DECISION)(new Request(`http://localhost${DECISION}?doc=${docId}&member=${memberId}`, {
      headers: { ...(userId && { "x-user": userId }) },
    }), {} as never);
    return { status: response.status, body: await response.json() as Json };
  }
  const readers = async (docId: string) => (await listDocAccessMembers({ organizationId: w.orgId, userId: w.hugo }, docId)).map(({ memberId }) => memberId);
  const slackButton = (action: string) => w.slackCard().blocks.flatMap((block: Json) => block.elements ?? []).find((button: Json) => button.action_id === "waka_doc_access_" + action);
  /** Every message that left Waka, on any channel. */
  const sent = () => w.slackCalls.filter(call => call.operation === "chat.postMessage").length + w.teamsCalls.length + w.emails.length;
  /** Everything Lin got. */
  const told = async () => ({
    web: await w.chat(w.lin), slack: w.slackCalls.filter(call => call.operation === "chat.postMessage" && call.body.channel === "DULIN"),
    emails: w.emails.filter(mail => mail.to.includes(w.lin + "@example.test")),
  });
  return { ...w, linMember: lin, publish, ask, decide, look, readers, slackButton, sent, told };
}

test("the answer to a request is the same for every Doc ID and does not wait for any of them", async t => {
  const w = await fixture(t);
  const elsewhere = await makeTestOrg(), stranger = await makeTestUser(), moe = await makeTestUser();
  t.after(async () => { await dropTestOrgs([elsewhere]); await dropTestUsers([stranger, moe]); });
  await makeTestMember(elsewhere, stranger);
  await makeTestMember(w.orgId, moe);
  const [fresh, open, repeated, declined] = [await w.publish(w.ada, "Fresh"), await w.publish(w.ada, "Open", "team"), await w.publish(w.ada, "Repeated"), await w.publish(w.ada, "Declined")];
  const foreign = await w.publish(stranger, "Foreign", "specific", elsewhere);
  for (const docId of [repeated, declined]) assert.ok(await claimDocRequest({ docId, memberId: w.linMember }));
  await decideDocRequest({ organizationId: w.orgId, userId: w.ada }, { docId: declined, memberId: w.linMember }, "decline", "web");
  for (let i = 0; i < 10; i++) assert.ok(await claimDocRequest({ docId: randomUUID(), memberId: w.memberId(moe) }));

  const asks = [["missing", w.lin], [foreign, w.lin], [open, w.lin], [repeated, w.lin], [declined, w.lin], [fresh, moe], [fresh, w.lin]] as const;
  const requests = await db.transaction(async tx => {
    // Nobody can look at a Doc while this lock is held.
    await tx.execute(sql`LOCK TABLE doc IN ACCESS EXCLUSIVE MODE`);
    const running = asks.map(([docId, userId]) => send(REQUEST, userId, { docId }));
    const responses = await Promise.race([Promise.all(running.map(({ response }) => response)), sleep(5_000)]);
    assert.ok(responses, "an answer waited for a Doc");
    const answers = await Promise.all(responses.map(async response => [response.status, [...response.headers], await response.text()]));
    for (const answer of answers) assert.deepEqual(answer, answers[0]);
    assert.deepEqual([answers[0]![0], answers[0]![2]], [202, "{}"]);
    assert.equal(w.sent(), 0);
    return running;
  });
  await Promise.all(requests.map(({ done }) => done()));
  assert.deepEqual((await w.chat(w.ada)).map(text => docAccessMessage(text)?.request), [{ docId: fresh, memberId: w.linMember }], "only the first request for a closed Doc of the team is passed on");
  assert.equal(w.sent(), 1);
  assert.deepEqual(await w.chat(w.lin), []);
});

test("a request without a session or with something else than JSON is refused before any Doc is looked up", async t => {
  const w = await fixture(t);
  for (const docId of [await w.publish(w.ada), "missing"]) {
    assert.equal((await send(REQUEST, null, { docId }).response).status, 401);
    assert.equal((await send(REQUEST, w.lin, { docId }, "text/plain").response).status, 415);
    assert.equal((await w.look(null, docId)).status, 401);
    assert.equal((await w.decide(null, docId, "allow")).status, 401);
    assert.equal((await send(DECISION, w.ada, { docId, memberId: w.linMember, decision: "allow" }, "text/plain").response).status, 415);
  }
  for (const body of [{}, { docId: "a/b" }, { docId: "x".repeat(65) }, null]) assert.equal((await send(REQUEST, w.lin, body).response).status, 400);
  assert.equal(w.sent(), 0);
});

test("Allow in Slack lets this one person in and sends them the link", async t => {
  const w = await fixture(t);
  const docId = await w.publish(w.ada);
  await w.ask(docId);
  const card = w.slackCard();
  assert.equal(card.text, "Lin wants to see your document “Q3 plan”");
  assert.deepEqual(card.blocks.map((block: Json) => block.text?.text ?? block.elements.map((part: Json) => part.text.text ?? part.text)),
    [card.text, [w.lin + "@example.test"], ["Allow viewing", "Don't allow", "Open document"]]);
  assert.equal(w.slackButton("open").url, `https://waka.example.test/p/${docId}`);
  assert.deepEqual([w.teamsCalls.length, w.emails.length], [0, 0], "one app is enough");
  const [shown] = await w.chat(w.ada);
  assert.deepEqual(docAccessMessage(shown!)?.request, { docId, memberId: w.linMember });
  assert.match(docAccessMessage(shown!)!.body, /Lin wants to see your document “Q3 plan”/);

  const before = w.slackCalls.length;
  await w.press(w.slackButton("allow"), { channel: { id: "CPUBLIC" } });
  await w.press({ action_id: "waka_doc_access_open" });
  assert.equal(w.slackCalls.length, before, "a card outside a DM and the link button do nothing");
  for (const user of ["ULIN", "USTRANGER"]) {
    await w.press(w.slackButton("allow"), { user: { id: user } });
    assert.doesNotMatch(textOf(w.slackCalls.at(-1)), /Q3 plan/);
  }
  assert.deepEqual(await w.readers(docId), []);

  assert.equal((await w.press(w.slackButton("allow"))).status, 200);
  assert.deepEqual(await w.readers(docId), [w.linMember]);
  const settled = w.slackCalls.findLast(call => call.operation === "response_url")!.body;
  assert.deepEqual([settled.replace_original, settled.text], [true, DOC_ACCESS_COPY.en.allowed("Lin", "Q3 plan")]);
  assert.doesNotMatch(textOf(settled.blocks), /waka_doc_access/);
  const { web, slack, emails } = await w.told();
  assert.equal(slack.length, 1);
  assert.equal(slack[0]!.body.markdown_text, `「Q3 plan」现在可以查看了。\n\n[打开文档](https://waka.example.test/p/${docId})`);
  assert.deepEqual([web.length, emails.length], [1, 0]);
  assert.deepEqual(docAccessMessage(web[0]!), { body: `「[Q3 plan](/p/${docId})」现在可以查看了。` });

  await w.press(w.slackButton("decline"));
  assert.equal(w.slackCalls.at(-1)!.body.text, DOC_ACCESS_COPY.en.allowed("Lin", "Q3 plan"), "an old card says how it is now");
  assert.equal((await w.told()).slack.length, 1);
});

test("Don't allow tells the person who asked nothing", async t => {
  const w = await fixture(t);
  const docId = await w.publish(w.ada);
  await w.ask(docId);
  await w.press(w.slackButton("decline"));
  assert.equal(w.slackCalls.at(-1)!.body.text, DOC_ACCESS_COPY.en.declined("Lin", "Q3 plan"));
  assert.deepEqual(await w.told(), { web: [], slack: [], emails: [] });
  assert.deepEqual(await w.readers(docId), []);
  assert.equal((await w.look(w.ada, docId)).body.state, "declined", "the web card follows an answer from Slack");
  const before = w.sent();
  assert.equal(await w.ask(docId), 202);
  assert.equal(w.sent(), before, "asking again reaches nobody");
});

test("a creator who only uses Slack gets a card without the page link", async t => {
  const w = await fixture(t);
  const { slackTeamId } = (await db.query.slackConnection.findFirst({ where: { organizationId: w.orgId } }))!;
  await db.update(tables.user).set({ email: placeholderEmail(slackTeamId, "USENDER"), emailVerified: false }).where(eq(tables.user.id, w.ada));
  const docId = await w.publish(w.ada);
  await w.ask(docId);
  assert.equal(w.slackButton("open"), undefined);
  assert.doesNotMatch(textOf(w.slackCard()), /\/p\//);
  await w.press(w.slackButton("allow"));
  assert.deepEqual(await w.readers(docId), [w.linMember]);
  // They cannot open the page the answer names, so it also says that they can ask here.
  assert.match(w.slackCalls.findLast(call => call.operation === "response_url")!.body.text, /or ask me here/);
  const here = { en: "ask me here", zh: "在这里告诉我", "pt-BR": "para mim aqui", de: "mich hier darum" };
  for (const locale of LOCALES) {
    for (const state of ["live", "allowed", "ended"] as const) assert.ok(docAccessText(state, { title: "Q3 plan", name: "Lin" }, locale).includes(here[locale]), `${locale} ${state}`);
  }
});

test("a Slack card that a second press emptied gets its buttons back when the first one could not share the Doc", async t => {
  const w = await fixture(t);
  // The team's data can be confirmed by whoever shares the Doc. Grace's own account can be shown only by her.
  for (const [ownerMemberId, state] of [[null, "live"], [w.memberId(w.grace), "owner"]] as const) {
    const [account] = await db.insert(tables.connection).values({
      organizationId: w.orgId, provider: "crm", remoteUserId: randomUUID(), accountLabel: state, ownerMemberId,
    }).returning();
    const publisher = ownerMemberId ? w.grace : w.ada;
    const data: NonNullable<Parameters<typeof publishDoc>[0]["data"]> = [{
      name: "orders", memberId: w.memberId(publisher), connectionId: account!.id, customApiId: null, mcpServerId: null, operation: "crm.list", input: {},
      selection: { rows: "", fields: ["id"] }, refreshMinutes: 60,
    }];
    const html = Buffer.from("<!doctype html><html><head><title>T</title></head><body>Board</body></html>");
    const { doc: { id: docId } } = await publishDoc({
      actor: { organizationId: w.orgId, userId: publisher }, blobs: new MemoryBlobStore(), title: "Board", source: html, bytes: html, assets: [],
      sourceFormat: "html", visibility: "specific", data, confirmData: await docDataConfirmation(null, data, "specific", []),
    });
    await db.update(tables.doc).set({ createdByUserId: w.ada }).where(eq(tables.doc.id, docId));
    await w.ask(docId);
    const allow = w.slackButton("allow");
    const cards = () => w.slackCalls.filter(call => call.operation === "response_url").map(({ body }) => body);
    const { first } = await db.transaction(async tx => {
      // Nobody can share the Doc while this lock is held.
      await tx.select({ id: tables.doc.id }).from(tables.doc).where(eq(tables.doc.id, docId)).for("update");
      const pressed = w.press(allow);
      while ((await db.query.chatStateCache.findFirst({ where: { keyPrefix: DOC_REQUEST_PREFIX + w.linMember, cacheKey: docId } }))!.value !== "allowed") await sleep(10);
      await w.press(allow);
      assert.equal(cards().at(-1)!.text, DOC_ACCESS_COPY.en.ended);
      return { first: pressed };
    });
    await first;
    const card = cards().at(-1)!;
    assert.equal(card.replace_original, true);
    assert.deepEqual(card.blocks.slice(0, -1).map((block: Json) => block.text?.text ?? block.elements[0].text),
      [DOC_ACCESS_COPY.en.toCreator("Lin", "Board"), w.lin + "@example.test", docAccessText(state, { title: "Board", name: "Lin" }, "en")]);
    const buttons = card.blocks.at(-1).elements as Json[];
    assert.deepEqual(buttons.map(button => button.text.text), ["Allow viewing", "Don't allow", "Open document"]);
    assert.equal(buttons[0]!.value, allow.value);
    assert.deepEqual(await w.readers(docId), []);
    // The buttons work, so the card is right about them.
    await w.press(buttons[1]!);
    assert.equal(cards().at(-1)!.text, DOC_ACCESS_COPY.en.declined("Lin", "Board"));
  }
});

test("Teams counts only a press by the person the card was sent to", async t => {
  const w = await fixture(t);
  const docId = await w.publish(w.grace);
  await w.ask(docId);
  const card = w.teamsCard();
  assert.deepEqual(card.body.map((block: Json) => block.inlines[0].text), ["Lin möchte Ihr Dokument „Q3 plan“ sehen", w.lin + "@example.test"]);
  assert.deepEqual([w.slackCalls.filter(call => call.operation === "chat.postMessage").length, w.emails.length], [0, 0]);
  const [{ data: allow }] = card.actions;
  assert.equal(card.actions[2].url, `https://waka.example.test/p/${docId}`);
  const press = (value: Json, change: Json = {}) => w.answerTeams(submitTeamsDocAccess, value, change);

  const before = w.teamsCalls.length;
  for (const change of [{ from: { id: "grace-teams", aadObjectId: "someone-else" } }, { conversation: { id: "other-dm", conversationType: "personal" } }, { recipient: { id: "other-bot" } }, { scope: "channel" }]) {
    assert.equal(await press(allow, change), true);
  }
  assert.equal(w.teamsCalls.length, before, "someone Teams does not vouch for gets no answer");
  assert.equal(await press({ wakaSkill: "x", decision: "publish" }), false, "another card's button is left alone");
  await press({ ...allow, recipientId: w.memberId(w.ada) }, { raw: { channelId: "msteams", locale: "pt-BR" } });
  assert.equal(w.teamsCalls.at(-1)!.body.text, DOC_ACCESS_COPY["pt-BR"].ended, "a card made out to someone else is not accepted");
  assert.deepEqual(await w.readers(docId), []);

  // The person's Teams-only account became the one they sign in to with Microsoft.
  const signedIn = await makeTestUser();
  t.after(() => dropTestUsers([signedIn]));
  await db.insert(tables.account).values({ id: randomUUID(), userId: signedIn, providerId: "microsoft", accountId: microsoftAccountId(w.from.tenantId, w.from.aadObjectId), updatedAt: new Date() });
  await transaction(tx => mergeMember(tx, { organizationId: w.orgId, from: { userId: w.grace, memberId: w.memberId(w.grace) }, to: { userId: signedIn } }));
  await press(allow);
  assert.deepEqual(await w.readers(docId), [w.linMember]);
  const { operation, body } = w.teamsCalls.at(-1)!;
  assert.equal(operation, "PUT /card");
  assert.deepEqual([body.attachments[0].content.body[0].inlines[0].text, body.attachments[0].content.actions], [DOC_ACCESS_COPY.en.allowed("Lin", "Q3 plan"), []]);
  assert.equal((await w.told()).slack.length, 1);
});

test("someone who may no longer share the Doc keeps the card with the reason, in Slack and Teams", async t => {
  const w = await fixture(t);
  const docId = await w.publish(w.hugo);
  // Hugo left, so the admins were asked. Ada and Grace became members who can read the Doc.
  await db.delete(tables.member).where(eq(tables.member.userId, w.hugo));
  await w.ask(docId);
  const [{ data: allow }] = w.teamsCard().actions;
  await db.insert(tables.docMemberAccess).values([w.ada, w.grace].map(userId => ({ docId, organizationId: w.orgId, memberId: w.memberId(userId) })));
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.organizationId, w.orgId));
  await w.press(w.slackButton("allow"));
  const notice = w.slackCalls.at(-1)!.body;
  assert.deepEqual([notice.replace_original, notice.response_type, notice.text], [false, "ephemeral", DOC_ACCESS_COPY.en.forbidden]);
  await w.answerTeams(submitTeamsDocAccess, allow);
  const again = w.teamsCalls.at(-1)!.body.attachments[0].content;
  assert.equal(again.body.at(-1).inlines[0].text, DOC_ACCESS_COPY.de.forbidden);
  assert.deepEqual(again.actions[0].data, allow);
  assert.equal(await db.$count(tables.docMemberAccess, eq(tables.docMemberAccess.docId, docId)), 2);
  assert.deepEqual((await w.told()).slack, []);
});

test("the card goes to the first app that takes it, and to email only without one", async t => {
  const w = await fixture(t);
  const memberId = w.memberId(w.hugo), telegramUserId = String(randomInt(1e9, 1e10)), threadId = "linq:" + randomUUID(), boundAt = new Date();
  Object.assign(process.env, {
    WHATSAPP_PHONE_NUMBER_ID: "100000001", WHATSAPP_DISPLAY_NUMBER: "15550001111", WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test", WHATSAPP_AI_REGION_RESTRICTION: "false",
    TELEGRAM_BOT_TOKEN: "123:test", LINQ_API_KEY: "test", LINQ_WEBHOOK_SECRET: `whsec_${Buffer.from("test").toString("base64")}`, LINQ_PHONE_NUMBER: "+14155550100", LINQ_API_BASE_URL: "https://linq.test",
  });
  const [{ configuredWhatsapp }, { configuredImessage }] = [await loadWhatsappChannel(), await loadImessageChannel()];
  t.after(async () => { for (const active of [await configuredWhatsapp(), await configuredImessage()]) await active?.state.disconnect(); });
  await db.insert(tables.telegramBinding).values([[memberId, telegramUserId], ...[w.ada, w.grace].map(userId => [w.memberId(userId), String(randomInt(1e9, 1e10))])]
    .map(([member, user]) => ({ memberId: member!, telegramUserId: user!, boundAt })));
  await db.insert(tables.imessageBinding).values({ memberId, handle: `+1415${randomInt(1e6, 1e7)}`, threadId, line: "+14155550100", boundAt });
  await db.insert(tables.whatsappBinding).values({ memberId, waUserId: "1555" + String(randomInt(1e9)).padStart(9, "0"), boundAt, teamNumber: "15550001111" });
  const apps: { app: string; body: string }[] = [];
  const passed = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const app = { "api.telegram.org": "telegram", "linq.test": "imessage", "graph.facebook.com": "whatsapp" }[new URL(input instanceof Request ? input.url : input).hostname];
    if (!app) return passed(input, init);
    apps.push({ app, body: input instanceof Request ? await input.clone().text() : String(init?.body) });
    return Response.json(app === "telegram" ? { ok: true, result: { message_id: 1, date: 1, chat: { id: Number(telegramUserId), type: "private" }, text: "" } }
      : app === "imessage" ? { chat_id: threadId, message: { id: randomUUID(), parts: [], created_at: new Date().toISOString() } }
        : { messaging_product: "whatsapp", contacts: [], messages: [{ id: "wamid." + randomUUID() }] });
  });
  const chat = `https://waka.example.test/chat?org=${w.orgId}`;
  /** Where the creator hears about a new Doc of theirs, apart from web chat. */
  async function reached(creator: string) {
    const from = [w.slackCalls.length, w.teamsCalls.length, apps.length, w.emails.length] as const;
    const cards = (await w.chat(creator)).length;
    const docId = await w.publish(creator);
    await w.ask(docId);
    assert.equal((await w.chat(creator)).length, cards + 1, "web chat always gets the card");
    assert.deepEqual((await w.look(creator, docId)).body.state, "open");
    return [...w.slackCalls.slice(from[0]).flatMap(call => call.operation === "chat.postMessage" ? "slack" : []), ...w.teamsCalls.slice(from[1]).map(() => "teams"),
      ...apps.slice(from[2]).map(({ app }) => app), ...w.emails.slice(from[3]).map(() => "email")];
  }
  assert.deepEqual(await reached(w.ada), ["slack"]);
  assert.deepEqual(await reached(w.grace), ["teams"]);
  assert.deepEqual(await reached(w.hugo), ["telegram"]);
  assert.ok(apps.at(-1)!.body.includes(chat), apps.at(-1)!.body);
  await db.delete(tables.telegramBinding).where(eq(tables.telegramBinding.memberId, memberId));
  assert.deepEqual(await reached(w.hugo), ["imessage"]);
  assert.ok(apps.at(-1)!.body.includes(chat), apps.at(-1)!.body);
  await db.delete(tables.imessageBinding).where(eq(tables.imessageBinding.memberId, memberId));
  assert.deepEqual(await reached(w.hugo), ["whatsapp", "email"], "Meta can refuse a WhatsApp message later");
  await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberId));
  assert.deepEqual(await reached(w.hugo), ["email"]);
  const mail = w.emails.at(-1)!;
  assert.deepEqual([mail.to, mail.subject], [[w.hugo + "@example.test"], "Lin wants to see “Q3 plan”"]);
  assert.ok(mail.text.includes(chat));
  await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, w.hugo));
  assert.deepEqual(await reached(w.hugo), []);
});

test("without a creator on the team the admins are asked", async t => {
  const w = await fixture(t);
  const left = await makeTestUser();
  t.after(() => dropTestUsers([left]));
  await makeTestMember(w.orgId, left);
  const docs = [await w.publish(left, "Of someone who left"), await w.publish(left, "By an automation")];
  await db.update(tables.doc).set({ createdByUserId: null }).where(eq(tables.doc.id, docs[1]!));
  await db.delete(tables.member).where(eq(tables.member.userId, left));
  for (const [i, docId] of docs.entries()) {
    await w.ask(docId);
    for (const admin of [w.ada, w.grace, w.hugo]) {
      const cards = await w.chat(admin);
      assert.deepEqual([cards.length, docAccessMessage(cards[i]!)?.request?.docId], [i + 1, docId]);
    }
  }
  assert.equal(w.slackCard().text, DOC_ACCESS_COPY.en.toAdmin("Lin", "By an automation"));
  assert.deepEqual(w.emails.map(mail => mail.to), docs.map(() => [w.hugo + "@example.test"]));
  assert.equal((await w.decide(w.hugo, docs[0]!, "allow")).body.state, "allowed");
  assert.equal((await w.look(w.grace, docs[0]!)).body.state, "allowed", "every admin's card shows the first answer");
});

test("someone can ask about a Doc of a team they do not have open, and its creator answers from any team", async t => {
  const w = await fixture(t);
  const other = await makeTestOrg();
  t.after(() => dropTestOrgs([other]));
  for (const userId of [w.lin, w.hugo]) await makeTestMember(other, userId);
  const docId = await w.publish(w.hugo, "Roadmap", "specific", other);
  await w.ask(docId);
  assert.ok(w.emails.at(-1)!.text.includes(`https://waka.example.test/chat?org=${other}`));
  const memberId = `m-${other}-${w.lin}`;
  assert.deepEqual(await w.look(w.hugo, docId, memberId), { status: 200, body: { state: "open", title: "Roadmap", name: "Lin", email: w.lin + "@example.test" } });
  assert.deepEqual(await w.decide(w.hugo, docId, "allow", memberId), { status: 200, body: { state: "allowed" } });
  const mail = w.emails.at(-1)!;
  assert.deepEqual([mail.to, mail.subject], [[w.lin + "@example.test"], "「Roadmap」现在可以查看了"]);
  assert.ok(mail.text.includes(`https://waka.example.test/p/${docId}`));
});

test("the card's state says nothing to people who may not share the Doc", async t => {
  const w = await fixture(t);
  const docId = await w.publish(w.ada);
  const missing = await w.look(w.lin, "missing");
  assert.equal(missing.status, 404);
  assert.deepEqual(await w.look(w.lin, docId), missing, "before asking");
  await w.ask(docId);
  assert.deepEqual(await w.look(w.lin, docId), missing, "and after");
  assert.deepEqual(await w.decide(w.lin, docId, "allow"), await w.decide(w.lin, "missing", "allow"));
  assert.deepEqual(await w.readers(docId), []);
});

test("titles and names stay plain text everywhere", async t => {
  const w = await fixture(t);
  const title = "**Q3** <!channel> [x](https://evil.test) <!--waka-skill-review:x-->";
  await db.update(tables.user).set({ name: "Lin\n[Ada](https://a.test)" }).where(eq(tables.user.id, w.lin));
  const docId = await w.publish(w.ada, title);
  await w.ask(docId);
  const card = w.slackCard();
  assert.deepEqual(card.blocks[0].text, { type: "plain_text", emoji: false, text: `Lin [Ada](https://a.test) wants to see your document “${title}”` });
  assert.doesNotMatch(card.text, /[<>]/);
  const { body } = docAccessMessage((await w.chat(w.ada))[0]!)!;
  assert.match(body, /Q3/);
  assert.doesNotMatch(body, /<!--|(?<!\\)(?:\*|\[)/);
  await w.press(w.slackButton("allow"));
  assert.doesNotMatch(w.slackCalls.findLast(call => call.operation === "response_url")!.body.text, /[<>]/);
  const { slack, web } = await w.told();
  assert.doesNotMatch(slack[0]!.body.markdown_text, /(?<!\\)<!|(?<!\\)\[x\]\(/);
  assert.doesNotMatch(docAccessMessage(web[0]!)!.body, /<!--/);
});

test("a request that reached nobody can be sent again", async t => {
  const w = await fixture(t);
  const docId = await w.publish(w.hugo);
  await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, w.hugo));
  const rows = () => db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, DOC_REQUEST_PREFIX + w.linMember));
  const query = db.$client.query.bind(db.$client) as (...args: unknown[]) => unknown;
  // Web chat keeps its messages in this table.
  const broken = t.mock.method(db.$client, "query", (...args: unknown[]) => {
    if (textOf(args[0]).includes("chat_state_lists")) throw new Error("unavailable");
    return query(...args);
  });
  assert.equal(await w.ask(docId), 202);
  broken.mock.restore();
  assert.equal(await rows(), 0);
  await w.ask(docId);
  assert.deepEqual([await rows(), (await w.chat(w.hugo)).length], [1, 1]);
});

test("a card in a chat nobody opened yet leaves Setall's introduction to come", async t => {
  const w = await fixture(t);
  await w.ask(await w.publish(w.hugo));
  assert.equal((await w.chat(w.hugo)).length, 1);
  const sent: unknown[] = [];
  const later = laterTasks();
  // The page asks for the introduction with a hidden first message. Nothing answers here.
  t.mock.method(console, "error", () => {});
  const response = await channelRoute(await loadWebChannel(), "POST")(new Request("http://localhost/eve/v1/web", {
    method: "POST", headers: { "content-type": "application/json", "x-user": w.hugo },
    body: JSON.stringify({ id: "chat", messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text: WEB_CHAT_INTRO }] }] }),
  }), { ...later.args, from: () => ({ send: async (message: unknown) => { sent.push(message); throw new Error("no model"); } }) } as never);
  await response.text();
  await later.done().catch(() => undefined);
  assert.equal(sent.length, 1);
});

test("POST /eve/v1/doc-access/request records Sent entries identically for real, declined, missing, and other-team Docs", async t => {
  const w = await fixture(t);
  const otherOrg = await makeTestOrg(), stranger = await makeTestUser();
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, DOC_REQUEST_SENT_PREFIX + w.lin));
    await dropTestOrgs([otherOrg]);
    await dropTestUsers([stranger]);
  });
  await makeTestMember(otherOrg, stranger);
  const realDoc = await w.publish(w.ada, "Secret Roadmap");
  const foreignDoc = await w.publish(stranger, "Foreign Roadmap", "specific", otherOrg);
  const missingDoc = "missing-" + randomUUID().slice(0, 8);

  for (const docId of [realDoc, missingDoc, foreignDoc]) {
    assert.equal(await w.ask(docId), 202);
  }
  const before = await listSentDocRequests({ organizationId: w.orgId, userId: w.lin });
  assert.equal(before.length, 3);
  assert.deepEqual(before.map(item => item.docId).sort(), [realDoc, missingDoc, foreignDoc].sort());
  for (const item of before) {
    assert.deepEqual([item.state, item.title], ["sent", null]);
  }

  // Declining the real Doc leaves Sent completely unchanged (same state, null title, same timestamp).
  assert.equal((await w.decide(w.ada, realDoc, "decline")).body.state, "declined");
  const after = await listSentDocRequests({ organizationId: w.orgId, userId: w.lin });
  assert.deepEqual(after, before);
});
