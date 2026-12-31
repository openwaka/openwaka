import { db, startGoal, tables, webThreadId } from "@waka/db";
import { eq, inArray, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, beforeEach, test, type TestContext } from "node:test";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import { setNextStepSuggestions } from "../../lib/api/team-settings";
import { WEB_CHAT_INTRO, clickMessage } from "@waka/protocol/web-chat";
import { claimNextStep, offerNextStep, validNextStep } from "./next-step";
import { loadWebChannel } from "./web-channel-fixture";
import { memberAuth } from "./whatsapp-auth";
import { startJob } from "../../lib/jobs";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");

const [orgId, userId, otherUserId] = [randomUUID(), randomUUID(), randomUUID()];
const member = { orgId, userId, memberId: randomUUID() }, other = { orgId, userId: otherUserId, memberId: randomUUID() };
let threadId = "", signedIn: string | null = userId;
const ENV = ["AI_GATEWAY_API_KEY", "WAKA_MODEL_BASE_URL", "WAKA_MODEL_FAST", "WAKA_BILLING", "WAKA_MODEL"] as const;
const saved = ENV.map(name => [name, process.env[name]] as const);
let web: Awaited<ReturnType<typeof loadWebChannel>>;

before(async () => {
  for (const name of ENV) delete process.env[name];
  process.env.AI_GATEWAY_API_KEY = "test-key";
  await db.insert(tables.organization).values({ id: orgId, name: "Next step", slug: orgId });
  for (const person of [member, other]) {
    await db.insert(tables.user).values({ id: person.userId, name: "Member", email: `${person.userId}@example.test`, emailVerified: true, timeZone: "UTC", locale: "en" });
    await db.insert(tables.member).values({ id: person.memberId, organizationId: orgId, userId: person.userId, role: "member" });
  }
  setSessionResolverForTests(async () => signedIn);
  setActiveOrgResolverForTests(async () => orgId);
  web = await loadWebChannel();
});
beforeEach(async () => {
  signedIn = userId;
  threadId = webThreadId(member.memberId);
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'web' AND cache_key LIKE ${"%" + threadId + "%"}`);
  await db.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix = 'web' AND list_key LIKE ${"%" + threadId}`);
});
after(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  setSessionResolverForTests();
  setActiveOrgResolverForTests();
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [userId, otherUserId]));
  await db.$client.end();
});

const rows = () => sql`FROM chat_state_lists WHERE list_key = ${"msg-history:" + threadId}`;
/** Save what the member wrote, in the form of the last message. */
const write = (id: string, text: string) => db.execute(sql`INSERT INTO chat_state_lists (key_prefix, list_key, value)
  SELECT key_prefix, list_key, (value::jsonb || ${JSON.stringify({ id, text })}::jsonb || jsonb_build_object('author', value::jsonb -> 'author' || '{"isMe":false,"isBot":false}'))::text
  ${rows()} ORDER BY seq DESC LIMIT 1`);

/** Settle the turn of a member's message as Eve does, which saves its reply. Returns the ID of that message. */
async function settle(messageId: string, text: string, { outcome = "completed", attributes = {}, question = `Question ${messageId}` }: { question?: string; outcome?: string; attributes?: Record<string, string> } = {}) {
  const sessionId = randomUUID(), turnId = randomUUID();
  const auth = memberAuth("waka-web", member, { webThreadId: threadId, webMessageId: messageId, ...attributes });
  const view = emptySessionView();
  const fold = (type: string, data: object) => {
    const fact = { type, data, scope: { turnId } };
    foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
    return fact;
  };
  fold("turn.started", { turnId, follows: null, cause: { deliveryId: messageId } });
  const session = { id: sessionId, sessionId, auth: { current: auth, initiator: auth }, turn: { id: turnId } };
  const container = new ContextContainer();
  container.set(SessionKey, session);
  const emit = (type: string, data: object) => contextStorage.run(container, () =>
    Reflect.get(web, "adapter")[type](fold(type, data), { waitUntil: () => {}, state: {}, session, view }));
  fold("content.completed", { partId: "reply", kind: "text", phase: "reply", value: text });
  await emit("turn.settled", { turnId, outcome, reply: ["reply"], ...(outcome === "failed" && { error: { code: "model_failed", message: "The model failed." } }) });
  // The message was there before its reply. Only the reply shows this test the stored form, so put it back behind the message.
  const [saved] = await db.execute<{ seq: string }>(sql`SELECT seq ${rows()} ORDER BY seq DESC LIMIT 1`, "objects") as [{ seq: string }];
  await write(messageId, question);
  await db.execute(sql`INSERT INTO chat_state_lists (key_prefix, list_key, value) SELECT key_prefix, list_key, value FROM chat_state_lists WHERE seq = ${saved.seq}`);
  await db.execute(sql`DELETE FROM chat_state_lists WHERE seq = ${saved.seq}`);
  return messageId;
}

/** The fake AI Gateway. Every request for a suggestion is recorded. */
function gateway(t: TestContext, answer: (signal?: AbortSignal | null) => Response | Promise<Response>) {
  const calls: { model: string | null; body: { prompt: { role: string; content: string | { text: string }[] }[]; tools?: unknown[]; maxOutputTokens: number; providerOptions: object } }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (!String(input).startsWith("https://ai-gateway.vercel.sh/")) return original(input, init);
    calls.push({ model: new Headers(init?.headers).get("ai-language-model-id"), body: JSON.parse(String(init?.body)) });
    return answer(init?.signal);
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}
const says = (text: string, finishReason = "stop") => () => Response.json({
  content: [{ type: "text", text }], finishReason: { unified: finishReason }, warnings: [], providerMetadata: { gateway: { cost: "0.0001" } },
  usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
});
const ask = async (message?: string, query: Record<string, string> = {}) => {
  const route = web.routes.find(candidate => candidate.path.endsWith("/next-step"))!;
  return await Reflect.get(route, "handler")(new Request("https://waka.example/eve/v1/web/next-step?" + new URLSearchParams({ ...query, ...(message && { message }) }), { method: "POST" }), {} as never) as Response;
};
const suggestion = async (message?: string) => (await (await ask(message)).json()).suggestion;
const save = (key: string, value: unknown) => db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value) VALUES ('web', ${key}, ${JSON.stringify(value)})`);

test("only one plain line that a member could send passes", () => {
  for (const text of ["Which of them is overdue?", "把这些整理成表格", "What's the total for Q3?", "Compare it with last year's figures", "None of these fit, show me more", "Use the file report.csv",
    "《合同》里有哪些风险？", "“第三季度”的数据有哪些？", "Ändere „Termin“", 'Change the title to "Q3 report"', '"Draft" or "Final", which is newer?']) {
    assert.equal(validNextStep(`  Setall, ${text}\n`), text);
  }
  assert.equal(validNextStep("Setall，" + "界".repeat(120)), "界".repeat(120));
  assert.equal(validNextStep("Setall, draft a reply"), "Draft a reply");
  // Without the name it may be a remark of the model or what Waka would say.
  for (const text of ["", "NONE", "none.", "Shall I draft a reply?", "Setall asked a question. So the right output is NONE.", "Setall, NONE", "Setall,"]) {
    assert.equal(validNextStep(text), null, JSON.stringify(text));
  }
  for (const text of ["a".repeat(121), "Two\nlines", "Two\r\nlines", "a\u2028b", "a\u202Eb", "a\u200Bb", '"Quoted"', "“Quoted”", "「引用」", "《合同》", "„Zitat“", "«Citation»", "`code`", "'Quoted'", "'What's next'",
    "See https://example.com", "Open www.example.com", "Open example.com/path", "[a](b)", "/skill do it", "／skill", "!deep think", "！deep", "Compare them !deep", "[waka:click] x"]) {
    assert.equal(validNextStep(`Setall, ${text}`), null, JSON.stringify(text));
  }
});

test("Tab follows the current request across language switches, independent of the interface locale", async t => {
  const en = "Which invoices are overdue?", zh = "哪些发票逾期了？";
  let output = "";
  gateway(t, () => says(output)());
  for (const [locale, question, answer, wrong] of [
    ["zh", "List our open invoices", en, zh],
    ["en", "列出未付发票", zh, en],
  ] as const) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
    output = JSON.stringify({ suggestion: "Setall, " + wrong });
    assert.equal(await suggestion(await settle(locale + "-wrong", "123", { question })), null);
    output = "Setall, " + wrong;
    assert.equal(await suggestion(await settle(locale + "-legacy", "123", { question })), null);
    output = JSON.stringify({ suggestion: "Setall, " + answer });
    assert.equal(await suggestion(await settle(locale + "-right", "123", { question })), answer);
  }
});

test("brief replies and links leave the suggestion language to the conversation", async t => {
  let answer = "请按金额排序";
  gateway(t, () => says("Setall, " + answer)());
  for (const [i, question] of ["ok", "yes", "Stripe", "https://example.test/invoices"].entries()) {
    await settle("zh" + i, "有三张未付发票。", { question: "列出未付发票" });
    assert.equal(await suggestion(await settle("brief" + i, "好的。", { question })), answer, question);
  }
  answer = "Sort by amount";
  await settle("en", "Three invoices are open.", { question: "List our open invoices" });
  assert.equal(await suggestion(await settle("brief-zh", "Done.", { question: "好的" })), answer);
});

test("a finished reply gets one suggestion, however often and from wherever it is asked for", async (t) => {
  const calls = gateway(t, says("Setall, Which of them is overdue?"));
  const events = captureProductEvents(t);
  await settle("m0", "You have three invoices.\n\nSee https://waka.example/connect/secret-token for access.");
  const reply = await settle("m1", "Invoices A, B and C are open.");
  const answers = await Promise.all(Array.from({ length: 5 }, () => suggestion(reply)));
  assert.deepEqual(answers.filter(Boolean), ["Which of them is overdue?"]);
  assert.equal(calls.length, 1);
  assert.equal(await suggestion(reply), null, "a later request is not a new generation");

  const [{ model, body }] = calls as [typeof calls[number]];
  assert.equal(model, "anthropic/claude-haiku-5.5");
  assert.equal(body.tools, undefined);
  assert.ok(body.maxOutputTokens <= 200);
  assert.deepEqual(body.providerOptions, { ...body.providerOptions, gateway: { tags: ["next-step"] } });
  const prompt = JSON.stringify(body.prompt);
  assert.match(prompt, /Invoices A, B and C are open/);
  assert.doesNotMatch(prompt, /secret-token/);

  const event = await events.next();
  assert.equal(event.event, "waka_next_step_generated");
  assert.equal(ownProperties(event).outcome, "suggested");
  assert.equal(ownProperties(event).client, "web");
  assert.equal(ownProperties(event).place, "chat");
  assert.doesNotMatch(JSON.stringify(event), /overdue|Invoices/);
  await events.none();
});

test("only the job's member gets one suggestion and one charge across clients", async (t) => {
  const jobId = randomUUID().replaceAll("-", "");
  threadId = webThreadId(member.memberId, jobId);
  await startJob(member.memberId, jobId, { title: "Invoices", service: null, taskId: null });
  const calls = gateway(t, says("Setall, Compare the invoices"));
  const events = captureProductEvents(t);
  await db.delete(tables.message).where(eq(tables.message.organizationId, orgId));
  await db.insert(tables.creditGrant).values({ id: randomUUID(), organizationId: orgId, source: "manual", amountMicros: BigInt(1_000), remainingMicros: BigInt(1_000) });
  process.env.WAKA_BILLING = "1";
  t.after(async () => {
    delete process.env.WAKA_BILLING;
    await db.delete(tables.creditGrant).where(eq(tables.creditGrant.organizationId, orgId));
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, other.memberId));
  });
  const reply = await settle("job-message", "Invoices are open.");
  signedIn = otherUserId;
  for (const role of ["member", "admin"]) {
    await db.update(tables.member).set({ role }).where(eq(tables.member.id, other.memberId));
    for (const conversation of [jobId, threadId]) assert.equal((await ask(reply, { conversation })).status, 404);
  }
  signedIn = userId;
  assert.equal((await ask(reply, { conversation: "a".repeat(24) })).status, 404);
  assert.equal(calls.length, 0);
  assert.deepEqual(await charges(), []);
  await events.none();
  const answers = await Promise.all(["app", "web"].map(async client => (await (await ask(reply, { conversation: jobId, client })).json()).suggestion));
  assert.deepEqual(answers.filter(Boolean), ["Compare the invoices"]);
  assert.equal(calls.length, 1);
  assert.equal((await charges()).length, 1);
  assert.equal((await db.query.creditGrant.findFirst({ where: { organizationId: orgId } }))!.remainingMicros, BigInt(900));
  const event = ownProperties(await events.next());
  assert.equal(event.place, "job");
  assert.equal(event.client, answers[0] ? "app" : "web");
  assert.doesNotMatch(JSON.stringify(event), new RegExp(`${jobId}|Compare|Invoices`));
  await events.none();
  const next = await settle("job-next", "More invoices.");
  await ask(next, { conversation: jobId, client: "unknown" });
  assert.equal(ownProperties(await events.next()).client, "web");
});

test("goal conversations get no offer and the route refuses them without generating", async (t) => {
  const calls = gateway(t, says("Setall, Anything"));
  const goal = "goal-" + randomUUID();
  threadId = webThreadId(member.memberId, goal);
  await settle("goal-message", "Done.");
  const offers = await db.execute(sql`SELECT 1 FROM chat_state_cache WHERE key_prefix = 'web' AND cache_key = ${"next-step:" + threadId}`, "objects");
  assert.deepEqual(offers, []);
  for (const conversation of [goal, threadId, webThreadId(other.memberId, goal)]) {
    assert.equal((await ask("goal-message", { conversation })).status, 404);
  }
  await startGoal({ app: "web", organizationId: orgId, userId, memberId: member.memberId, threadId }, {
    title: "Invoices", instruction: "Count invoices", plan: ["Count"], capMicros: BigInt(1000), visibility: "org",
  });
  signedIn = otherUserId;
  const history = web.routes.find(route => route.method === "GET")!;
  const readable = await Reflect.get(history, "handler")(new Request("https://waka.example/eve/v1/web?" + new URLSearchParams({ conversation: threadId })), {} as never);
  assert.equal(readable.status, 200, "the shared goal is readable by this member");
  assert.equal((await ask("goal-message", { conversation: threadId })).status, 404);
  assert.equal(calls.length, 0);
});

/** What the app says became of a suggestion. */
const count = async (use: unknown, conversation: string) => {
  const route = web.routes.find(candidate => candidate.method === "PATCH")!;
  const body = typeof use === "string" ? use : JSON.stringify(use);
  return (await Reflect.get(route, "handler")(new Request("https://waka.example/eve/v1/web/next-step?" + new URLSearchParams({ conversation }), { method: "PATCH", body }), {} as never) as Response).status;
};
const USES = [
  { action: "shown" }, { action: "dismissed" }, { action: "accepted", method: "keyboard" }, { action: "accepted", method: "touch" }, { action: "sent", edited: true }, { action: "sent", edited: false },
];

test("the app has what became of a suggestion counted, in the member's own chat and jobs", async (t) => {
  const jobId = randomUUID().replaceAll("-", "");
  await startJob(member.memberId, jobId, { title: "Invoices", service: null, taskId: null });
  process.env.WAKA_FLAG_NATIVE_CLIENT = "1";
  t.after(() => { delete process.env.WAKA_FLAG_NATIVE_CLIENT; });
  assert.equal(await count(USES[0], "chat"), 204, "also without analytics");
  await t.test("each use, and nothing else", async (t) => {
    const events = captureProductEvents(t);
    for (const [conversation, place] of [["chat", "chat"], [jobId, "job"]] as const) for (const use of USES) {
      assert.equal(await count(use, conversation), 204);
      const event = await events.next();
      assert.deepEqual([event.event, event.distinct_id, ownProperties(event)], ["waka_next_step", userId, { ...use, client: "app", place, product: "waka", source: "web", org_id: orgId }]);
    }
    await events.none();
  });
  await t.test("a failure of the analytics stays there", async (t) => {
    captureProductEvents(t, () => { throw new Error("offline"); });
    assert.equal(await count(USES[0], jobId), 204);
  });
});

test("nobody has a suggestion counted for another person, a goal, a team without the app, or in words of their own", async (t) => {
  const events = captureProductEvents(t);
  const jobId = randomUUID().replaceAll("-", ""), goal = webThreadId(member.memberId, "goal-" + randomUUID());
  await startJob(member.memberId, jobId, { title: "Invoices", service: null, taskId: null });
  await startGoal({ app: "web", organizationId: orgId, userId, memberId: member.memberId, threadId: goal }, {
    title: "Invoices", instruction: "Count invoices", plan: ["Count"], capMicros: BigInt(1000), visibility: "org",
  });
  process.env.WAKA_FLAG_NATIVE_CLIENT = "1";
  t.after(async () => {
    delete process.env.WAKA_FLAG_NATIVE_CLIENT;
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, other.memberId));
  });
  for (const use of [null, "", "shown", {}, { action: "opened" }, { action: "accepted" }, { action: "accepted", method: "voice" }, { action: "sent" }, { action: "sent", edited: "yes" },
    { action: "shown", edited: true }, { action: "shown", text: "Which of them is overdue?" }, { action: "shown", client: "web" }, { action: "shown", place: "job" }, { action: "shown", userId: otherUserId }]) {
    assert.equal(await count(use, jobId), 400, JSON.stringify(use));
  }
  for (const conversation of [goal, "a".repeat(24), webThreadId(other.memberId)]) assert.equal(await count(USES[0], conversation), 404, conversation);
  signedIn = otherUserId;
  for (const role of ["member", "admin"]) {
    await db.update(tables.member).set({ role }).where(eq(tables.member.id, other.memberId));
    for (const conversation of [jobId, goal, webThreadId(member.memberId), webThreadId(member.memberId, jobId)]) assert.equal(await count(USES[0], conversation), 404, conversation);
  }
  signedIn = null;
  assert.equal(await count(USES[0], jobId), 401);
  signedIn = userId;
  process.env.WAKA_FLAG_NATIVE_CLIENT = "0";
  assert.equal(await count(USES[0], jobId), 404);
  await events.none();
});

test("a page that asks before the reply is saved gets its suggestion once it is", async (t) => {
  gateway(t, says("Setall, Which of them is overdue?"));
  await save(`receipt:${threadId}:m1`, "session:m1");
  await save(`active:${threadId}`, { messageId: "m1", since: Date.now(), receipts: ["session:m1"], sessionId: "session", turnId: "turn" });
  const early = suggestion("m1");
  await settle("m1", "Invoices A, B and C are open.");
  await db.execute(sql`DELETE FROM chat_state_cache WHERE cache_key = ${"active:" + threadId}`);
  assert.equal(await early, "Which of them is overdue?");
});

test("the model reads six short messages at most and none of the page's own", async (t) => {
  const calls = gateway(t, says("NONE"));
  for (let i = 0; i < 4; i++) await settle(`m${i}`, `Reply ${i}`);
  await write("hidden", WEB_CHAT_INTRO);
  await write("click", clickMessage("run-1", "Approve"));
  await write("marked", "What is <!--waka-hidden--> open?");
  await (await import("../channels/web")).deliverDocAccess(member.memberId, { docId: "doc", asked: new Date(), request: { docId: "doc", memberId: "colleague" }, text: "Dana asks to open a Doc." });
  assert.equal(await suggestion(await settle("long", "START" + "x".repeat(10_000) + "END")), null);
  const { turns, latestRequest } = JSON.parse((calls[0]!.body.prompt.find(message => message.role === "user")!.content as { text: string }[])[0]!.text) as { turns: { from: string; text: string }[]; latestRequest: string };
  assert.equal(latestRequest, turns.findLast(({ from }) => from === "member")!.text, "the model needs the request apart from the conversation to keep its language");
  assert.deepEqual(turns.slice(0, 5), [
    { from: "member", text: "Question m3" }, { from: "waka", text: "Reply 3" }, { from: "member", text: "Approve" },
    { from: "member", text: "What is  open?" }, { from: "member", text: "Question long" },
  ]);
  assert.equal(turns.length, 6);
  assert.match(turns[5]!.text, /^START.*END$/);
  assert.ok(turns[5]!.text.length < 1_600);
});

test("no session, another member or a reply that is not the last one gets nothing and costs nothing", async (t) => {
  const calls = gateway(t, says("Setall, Anything"));
  const older = await settle("m1", "First.");
  const reply = await settle("m2", "Second.");
  signedIn = null;
  assert.equal((await ask(reply)).status, 401);
  signedIn = otherUserId;
  assert.equal(await suggestion(reply), null);
  signedIn = userId;
  assert.equal(await suggestion(older), null);
  assert.equal(await suggestion(), null);
  assert.equal(await suggestion("unknown"), null);
  assert.equal(calls.length, 0);
  assert.equal(await suggestion(reply), "Anything", "none of that used up the member's own");
});

test("a running turn, a failed or stopped reply, the introduction and an open card have none", async (t) => {
  const calls = gateway(t, says("Setall, Anything"));
  assert.equal(await suggestion(await settle("failed", "Half a repl", { outcome: "failed" })), null);
  assert.equal(await suggestion(await settle("stopped", "Half a repl", { outcome: "cancelled" })), null);
  assert.equal(await suggestion(await settle("intro", "Hi, I'm Setall.", { attributes: { webIntroduction: "true" } })), null);
  const reply = await settle("m1", "Done.");
  await save(`receipt:${threadId}:m1`, "session:m1");
  await save(`active:${threadId}`, { messageId: "m1", since: Date.now(), receipts: ["session:m1"], sessionId: "session", turnId: "turn" });
  assert.equal(await suggestion(reply), null, "Setall is still working");
  assert.equal(calls.length, 0);
  await db.execute(sql`DELETE FROM chat_state_cache WHERE cache_key = ${"active:" + threadId}`);
  // A card is a message of its own after the reply, and its turn has not settled.
  const card = "reply:m1:session:question";
  await db.execute(sql`INSERT INTO chat_state_lists (key_prefix, list_key, value) SELECT key_prefix, list_key,
    (value::jsonb || ${JSON.stringify({ id: card })}::jsonb)::text ${rows()} ORDER BY seq DESC LIMIT 1`);
  assert.equal(await suggestion(reply), null, "a question is open");
  assert.equal(calls.length, 0);
  await db.execute(sql`DELETE ${rows()} AND value LIKE ${"%" + card + "%"}`);
  assert.equal(await suggestion(reply), "Anything", "only the running turn and the card stood in the way");
});

test("a team without credits and a custom model endpoint have none", async (t) => {
  const calls = gateway(t, says("Setall, Anything"));
  const reply = await settle("m1", "Done.");
  process.env.WAKA_BILLING = "1";
  t.after(() => { delete process.env.WAKA_BILLING; delete process.env.WAKA_MODEL_BASE_URL; });
  assert.equal(await suggestion(reply), null);
  delete process.env.WAKA_BILLING;
  process.env.WAKA_MODEL_BASE_URL = "http://127.0.0.1:9/v1";
  assert.equal(await suggestion(reply), null);
  assert.equal(calls.length, 0);
  delete process.env.WAKA_MODEL_BASE_URL;
  assert.equal(await suggestion(reply), "Anything", "neither used it up");
  process.env.WAKA_MODEL_BASE_URL = "http://127.0.0.1:9/v1";
  const unmarked = await settle("m2", "Done again.");
  delete process.env.WAKA_MODEL_BASE_URL;
  assert.equal(await suggestion(unmarked), null, "nothing was offered while the endpoint was set");
  assert.equal(calls.length, 1);
});

/** What the team paid for suggestions, by the turn it belongs to. */
const charges = () => db.query.message.findMany({
  where: { organizationId: orgId, role: "assistant" }, columns: { turnId: true, costMicrosUsd: true, model: true, inputTokens: true, outputTokens: true, chatId: true },
});

test("the team pays for each suggestion once, as part of the replied turn, also when nothing can be shown", async (t) => {
  let answer = says("Setall, Which of them is overdue?");
  gateway(t, () => answer());
  await db.delete(tables.message).where(eq(tables.message.organizationId, orgId));
  await db.insert(tables.creditGrant).values({ id: randomUUID(), organizationId: orgId, source: "manual", amountMicros: BigInt(1_000), remainingMicros: BigInt(1_000) });
  process.env.WAKA_BILLING = "1";
  t.after(async () => {
    delete process.env.WAKA_BILLING;
    await db.delete(tables.creditGrant).where(eq(tables.creditGrant.organizationId, orgId));
  });
  const balance = async () => (await db.query.creditGrant.findFirst({ where: { organizationId: orgId } }))!.remainingMicros;
  const reply = await settle("m1", "Invoices A, B and C are open.");
  assert.deepEqual(await charges(), [], "a reply alone costs nothing here");
  await Promise.all([suggestion(reply), suggestion(reply), suggestion(reply)]);
  const [charge, ...more] = await charges();
  assert.deepEqual(more, []);
  assert.deepEqual([charge!.costMicrosUsd, charge!.model, charge!.inputTokens, charge!.outputTokens], [100, "anthropic/claude-haiku-5.5", 10, 5]);
  assert.equal(await balance(), BigInt(900));
  const chat = await db.query.chat.findFirst({ where: { id: charge!.chatId } });
  assert.equal(chat!.channelId, threadId, "it belongs to the member's own chat");

  answer = says("NONE");
  assert.equal(await suggestion(await settle("m2", "Bye.")), null);
  assert.equal(await balance(), BigInt(800));
});

test("a deployment without billing charges nothing, also when the team has a grant", async (t) => {
  const calls = gateway(t, says("Setall, Which of them is overdue?"));
  await db.delete(tables.message).where(eq(tables.message.organizationId, orgId));
  await db.insert(tables.creditGrant).values({ id: randomUUID(), organizationId: orgId, source: "manual", amountMicros: BigInt(1_000), remainingMicros: BigInt(1_000) });
  t.after(() => db.delete(tables.creditGrant).where(eq(tables.creditGrant.organizationId, orgId)));
  assert.equal(await suggestion(await settle("m1", "Invoices A, B and C are open.")), "Which of them is overdue?");
  assert.equal(calls.length, 1);
  assert.deepEqual(await charges(), []);
  assert.equal((await db.query.creditGrant.findFirst({ where: { organizationId: orgId } }))!.remainingMicros, BigInt(1_000));
});

test("an admin's switch stops suggestions and their cost at once", async (t) => {
  const calls = gateway(t, says("Setall, Anything"));
  const reply = await settle("m1", "Done.");
  const admin = { organizationId: orgId, userId, role: "admin" };
  assert.equal(await setNextStepSuggestions(admin, false), true);
  assert.equal(await suggestion(reply), null);
  assert.equal(calls.length, 0);
  await setNextStepSuggestions(admin, true);
  assert.equal(await suggestion(reply), "Anything");
  assert.equal(calls.length, 1);
});

test("a slow, failing or cut-off model shows nothing and is not asked again", async (t) => {
  let answer: (signal?: AbortSignal | null) => Response | Promise<Response> = says("Setall, Anything", "length");
  const calls = gateway(t, signal => answer(signal));
  const events = captureProductEvents(t);
  t.mock.method(console, "warn", () => {});
  assert.equal(await suggestion(await settle("cut", "Done.")), null);
  assert.equal(ownProperties(await events.next()).outcome, "none");

  answer = () => Response.json({ error: { message: "Mock model error" } }, { status: 503 });
  const failed = await settle("failing", "Done.");
  const response = await ask(failed);
  assert.deepEqual([response.status, await response.json()], [200, { suggestion: null }]);
  assert.equal(ownProperties(await events.next()).outcome, "failed");
  assert.equal(await suggestion(failed), null);
  assert.equal(calls.length, 2, "no retry");

  const timeout = AbortSignal.timeout, asked: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => { asked.push(ms); return timeout.call(AbortSignal, ms / 100); });
  answer = signal => new Promise((_, reject) => {
    // The timer of AbortSignal.timeout alone does not keep the process alive.
    const open = setTimeout(() => {}, 10_000);
    signal!.addEventListener("abort", () => { clearTimeout(open); reject(signal!.reason); });
  });
  assert.equal(await suggestion(await settle("slow", "Done.")), null);
  assert.ok(asked.includes(6_000));
  assert.equal(ownProperties(await events.next()).outcome, "failed");
});

test("a newer reply takes the place of an offer nobody asked for", async () => {
  const turn = { sessionId: "session", turnId: "turn-b" };
  await offerNextStep(threadId, "reply:a", { sessionId: "session", turnId: "turn-a" });
  await offerNextStep(threadId, "reply:b", turn);
  assert.equal(await claimNextStep(threadId, "reply:a"), null);
  assert.deepEqual((await Promise.all([1, 2, 3].map(() => claimNextStep(threadId, "reply:b")))).filter(Boolean), [turn]);
});
