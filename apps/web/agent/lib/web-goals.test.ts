import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { changeGoal, claimGoalGrants, db, grantManualCredits, setGoalApproval, startGoal, tables, webConversationThreadId, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import { changeGoalForMember, listGoalQuestions } from "../../lib/api/goals-api";
import { clickMessage } from "../../lib/web-chat";
import goalsHook from "../hooks/goals";
import { chatAudience } from "./chat-audience";
import { requireMember } from "./tool-support";
import { notifyWebGoal } from "./goals";
import credits from "../hooks/credits";
import { goal } from "../tools/goal";
import { goalMayRun } from "./goals";
import { dispatchDueReminders } from "./scheduled-run";
import { recordTurnCharge } from "./turn-credits";
import { memberAuth } from "./whatsapp-auth";

// Chat SDK exports only its import condition, even when tsx loads the channel as CommonJS.
const hook = registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
      return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
    }
  },
});
after(async () => { hook.deregister(); await db.$client.end(); });

async function fixture(t: TestContext) {
  const orgId = await makeTestOrg(), userId = await makeTestUser(), memberId = `m-${orgId}-${userId}`;
  await makeTestMember(orgId, userId);
  await db.update(tables.user).set({ email: userId + "@example.test", locale: "en" }).where(eq(tables.user.id, userId));
  const conversation = "goal-" + randomUUID();
  const threadId = webConversationThreadId(memberId, conversation);
  const actor = { app: "web" as const, organizationId: orgId, userId, memberId, threadId };
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1.25",
    RESEND_API_KEY: "fixture", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example.test" });
  const emails: { subject: string; text: string; html: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), "https://api.resend.com/emails");
    emails.push(JSON.parse(String(init.body)));
    return Response.json({ id: randomUUID() });
  });
  setSessionResolverForTests(async () => userId);
  setActiveOrgResolverForTests(async () => orgId);
  t.after(async () => {
    setActiveOrgResolverForTests();
    setSessionResolverForTests();
    await db.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix='web' AND position(${memberId} in list_key)>0`);
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix='web' AND position(${memberId} in cache_key)>0`);
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
  });
  const web = await import("../channels/web");
  const get = Reflect.get(web.channel.routes.find(route => route.method === "GET")!, "handler");
  const history = async (main = false) => {
    const response = await get(new Request("http://localhost/eve/v1/web" + (main ? "" : "?conversation=" + conversation)), {} as never);
    assert.equal(response.status, 200);
    return (await response.json()).messages;
  };
  const start = () => startGoal(actor, { title: "Orders", instruction: "Count orders", plan: ["Count"], capMicros: BigInt(1000) });
  return { web, history, actor, emails, orgId, userId, memberId, threadId, conversation, start };
}

test("grants expire after one day even when a first wake was missed", async t => {
  const { actor, threadId } = await fixture(t);
  const before = Date.now();
  const row = await startGoal(actor, { title: "Orders", instruction: "Count", plan: ["Count"], capMicros: BigInt(1000), transferGrants: ["reviewed"] });
  const cacheKey = `goal-grants:${row.id}:${actor.userId}:${threadId}`;
  const entry = await db.query.chatStateCache.findFirst({ where: { keyPrefix: "web", cacheKey } });
  assert.ok(entry?.expiresAt && entry.expiresAt.getTime() >= before + 86400000 && entry.expiresAt.getTime() <= Date.now() + 86400000);
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.cacheKey, cacheKey));
  assert.deepEqual(await claimGoalGrants({ ...actor, wakeId: row.id }), []);
});

test("Stop cancels only a matching receipt in the signed-in member's goal conversation", async t => {
  const { web, threadId, conversation } = await fixture(t);
  const receipt = "session:delivery";
  await db.insert(tables.chatStateCache).values([
    { keyPrefix: "web", cacheKey: `receipt:${threadId}:msg`, value: JSON.stringify(receipt) },
    { keyPrefix: "web", cacheKey: `active:${threadId}`, value: JSON.stringify({ sessionId: "session", turnId: "turn", receipts: [receipt] }) },
  ]);
  const cancel = t.mock.fn();
  const attachSession = (id: string) => { assert.equal(id, "session"); return { cancel }; };
  const remove = Reflect.get(web.channel.routes.find(route => route.method === "DELETE")!, "handler");
  for (const other of ["chat", "goal-" + randomUUID(), conversation]) {
    const result = await remove(new Request(`http://localhost/eve/v1/web?messageId=msg&conversation=${other}`, { method: "DELETE" }), { attachSession } as never);
    assert.equal(result.status, other === conversation ? 202 : 409);
  }
  assert.equal(cancel.mock.callCount(), 1);
  assert.deepEqual(cancel.mock.calls[0].arguments, [{ turnId: "turn" }]);
});

test("a goal keeps 500 messages across idle months, then 90 days after closing, while main chat expires", async t => {
  const { web, memberId, threadId, actor, history, start } = await fixture(t);
  await web.deliverNotice(memberId, "main", "Main reply");
  await web.postWebGoalReply(threadId, "first", "Draft reply");
  const cache = ["answered:card:", "uploads:file:", "sign-in-settled:card:"].map(key => key + threadId);
  await db.insert(tables.chatStateCache).values(cache.map(cacheKey => ({ keyPrefix: "web", cacheKey, value: "[]", expiresAt: new Date() })));
  const metadata = () => db.query.chatStateCache.findMany({ where: { keyPrefix: "web", cacheKey: { in: cache } } });
  const row = await start();
  assert.deepEqual((await metadata()).map(entry => entry.expiresAt), [null, null, null]);
  const key = "msg-history:" + threadId;
  await db.execute(sql`INSERT INTO chat_state_lists (key_prefix, list_key, value)
    SELECT key_prefix, list_key, jsonb_set(value::jsonb, '{id}', to_jsonb(n::text))::text
    FROM chat_state_lists, generate_series(1,499) n WHERE key_prefix='web' AND list_key=${key}`);
  await web.postWebGoalReply(threadId, "last", "Goal reply");
  await web.postWebGoalReply(threadId, "last", "No duplicate");
  const age = (days: number) => db.execute(sql`UPDATE chat_state_lists SET expires_at=expires_at-${days} * interval '1 day'
    WHERE key_prefix='web' AND list_key IN (${key}, ${"msg-history:" + webThreadId(memberId)})`);
  assert.equal((await history(true)).length, 1);
  await age(10);
  assert.deepEqual(await history(true), []);
  const messages = await history();
  assert.equal(messages.length, 500);
  assert.equal(messages[0].id, "1");
  assert.equal(messages.at(-1).id, "last");
  await changeGoal(actor, row.id, { action: "pause" });
  await age(100);
  assert.deepEqual(await history(), messages);
  await changeGoal(actor, row.id, { action: "stop" });
  assert.ok((await metadata()).every(entry => entry.expiresAt && entry.expiresAt.getTime() > Date.now() + 89 * 86400000));
  await age(89);
  assert.deepEqual(await history(), messages);
  await age(2);
  assert.deepEqual(await history(), []);
});

test("waiting starts once per question or approval, recent presence suppresses mail, and a result links to its page", async t => {
  const { actor, orgId, memberId, userId, threadId, history, emails, start } = await fixture(t);
  const { id } = await start();
  const current = memberAuth("waka-web", { orgId, memberId, userId }, { webThreadId: threadId });
  const ctx = { session: { auth: { current } } } as unknown as ToolContext;
  const update = (waitingFor?: string) => goal.execute({ action: "update", plan: [{ step: "Count", done: false }], progress: "Counting", waitingFor }, ctx);
  await update("How many?");
  await update("How many orders?");
  assert.equal(emails.length, 1);
  assert.equal(await setGoalApproval(actor, "Same wait"), undefined);
  await setGoalApproval(actor, null);
  await update();
  await history();
  await update("Which store?");
  assert.equal(emails.length, 1);
  await db.execute(sql`UPDATE chat_state_cache SET expires_at=now()-interval '1 second' WHERE key_prefix='web' AND cache_key=${"present:" + threadId}`);
  await update("Which store?");
  assert.equal(emails.length, 1);
  await update();
  await update("What day?");
  await goal.execute({ action: "finish", result: "Ready" }, ctx);
  assert.equal(emails.length, 3);
  assert.notEqual(emails[0].subject, emails[2].subject);
  for (const mail of emails) {
    assert.ok(mail.html.includes("/goals/" + id));
    assert.doesNotMatch(mail.text, /How many|What day|scheduled task/);
  }
});

for (const [reason, text] of [["access", /no longer use/], ["credits", /out of credits/], ["cap", /credit cap/]] as const) {
  test("one pause in the goal conversation for " + reason, async t => {
    const { orgId, memberId, threadId, history, emails, start } = await fixture(t);
    const row = await start();
    if (reason === "access") await db.delete(tables.member).where(eq(tables.member.id, memberId));
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    const tick = () => dispatchDueReminders(async job => { jobs.push(job); }, row.nextRunAt!, { reminderIds: [row.id] });
    await tick();
    if (reason !== "access") {
      const auth = { current: jobs[0].auth };
      if (reason === "cap") {
        await grantManualCredits(orgId, BigInt(100000));
        await recordTurnCharge({ auth, sessionId: "session", turnId: "wake", chargeId: "check", costMicrosUsd: 800 });
        assert.deepEqual(await Promise.all([goalMayRun(auth), goalMayRun(auth)]), [false, false]);
      } else {
        const cancel = t.mock.fn();
        await credits.events["model.requested"]!({ data: { owner: { turnId: "wake" } } } as never, { session: { id: "wake", auth }, cancel } as never);
        assert.equal(cancel.mock.callCount(), 1);
      }
    }
    await tick();
    assert.equal((await db.query.reminder.findFirst({ where: { id: row.id } }))?.status, "paused");
    const replies = await db.query.chatStateLists.findMany({ where: { keyPrefix: "web", listKey: "msg-history:" + threadId } });
    assert.equal(replies.length, 1);
    assert.match(replies[0].value, text);
    assert.equal(emails.length, reason === "access" ? 0 : 1);
    if (reason !== "access") {
      assert.deepEqual(await history(true), []);
      assert.ok(emails[0].html.includes("/goals/" + row.id));
    }
  });
}

const eve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { isSteeringDelivery } = eve("#kernel/admission.js");
const { principalOf } = eve("#kernel/principal.js");
const { ContextContainer, contextStorage } = eve("#context/container.js");
const { SessionKey } = eve("#context/keys.js");
const { emptySessionView, foldLine } = eve("#protocol/session-projection/fold.js");
const { snapshotOf } = eve("#protocol/session-projection/session-view.js");

type Input = { address: string; message?: string; answers?: unknown; auth: ReturnType<typeof memberAuth> & { attributes: Record<string, string> }; context?: string[]; answerText?: string; turnPolicy?: string };

async function sharing(t: TestContext) {
  const f = await fixture(t);
  const { web, actor, orgId, userId, conversation, threadId } = f;
  const other = await makeTestOrg();
  const [guest, third, outside] = await Promise.all([makeTestUser(), makeTestUser(), makeTestUser()]);
  await makeTestMember(orgId, guest);
  await makeTestMember(orgId, third);
  await makeTestMember(other, outside);
  t.after(async () => { await dropTestOrgs([other]); await dropTestUsers([guest, third, outside]); });
  await db.update(tables.user).set({ name: "Ada" }).where(eq(tables.user.id, userId));
  await db.update(tables.user).set({ name: "Bo", locale: "zh" }).where(eq(tables.user.id, guest));
  const joined = `m-${orgId}-${guest}`;
  const row = await f.start();
  const people = (...memberIds: string[]) => changeGoalForMember(actor, row.id, { action: "people", memberIds });
  const as = (id: string) => {
    setSessionResolverForTests(async () => id);
    setActiveOrgResolverForTests(async () => id === outside ? other : orgId);
  };
  const inbox: Input[] = [];
  const sessionId = randomUUID();
  const cancelled: string[] = [];
  const call = async (method: string, body?: object, query = "") => {
    const handler = Reflect.get(web.channel.routes.find(route => route.method === method)!, "handler");
    const request = new Request(`https://waka.example.test/eve/v1/web?conversation=${conversation}${query}`, { method, body: body && JSON.stringify(body) });
    const from = (address: string) => {
      const accept = (input: Input) => {
        inbox.push(input);
        return { sessionId, deliveryId: input.auth.attributes.webMessageId, stream: async function* () {} };
      };
      return {
        send: (message: string, options: Input) => accept({ ...options, address, message }),
        respond: (answers: unknown, options: Input) => accept({ ...options, address, answers }),
      };
    };
    return await handler(request, { from, waitUntil() {}, attachSession: () => ({ cancel: ({ turnId }: { turnId: string }) => cancelled.push(turnId) }) } as never) as Response;
  };
  const post = async (text: string, metadata = {}, id = randomUUID(), files: object[] = []) => {
    const response = await call("POST", { id: conversation, messages: [{ role: "user", id, metadata, parts: [{ type: "text", text }, ...files] }] });
    const body = await response.text();
    assert.doesNotMatch(body, /errorText/);
    return { status: response.status, body };
  };
  const get = async (query = "") => (await call("GET", undefined, query)).json();
  const save = (key: string, value: unknown) => db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value)
    VALUES ('web', ${key + threadId}, ${JSON.stringify(value)}) ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = excluded.value`);
  return { ...f, row, people, joined, guest, third, outside, as, inbox, post, call, get, sessionId, save, cancelled };
}

test("web goal approval stays with the owner while a colleague writes, then removal cuts off the next request", async t => {
  const f = await sharing(t);
  const { inbox, post, threadId, as, guest, joined, get, sessionId, web, row, actor } = f;
  await post("Private message");
  const privateTurn = inbox[0];
  assert.equal(privateTurn.address, threadId);
  assert.equal(privateTurn.context, undefined);
  assert.deepEqual(await chatAudience({ current: privateTurn.auth }), { audience: "direct", teamAllowed: true });
  assert.equal((await get()).messages[0].metadata, undefined);
  assert.deepEqual(await f.people(joined), { ok: true });
  await post("Please send the report");
  const current = inbox[1].auth;
  assert.match(String(inbox[1].context), /Ada.*owner/);
  const turnId = randomUUID(), interactionId = randomUUID(), callId = randomUUID();
  const session = { id: sessionId, sessionId, auth: { current, initiator: privateTurn.auth }, turn: { id: turnId } };
  const view = emptySessionView(), state = {};
  const scope = { turnId };
  const adapter = Reflect.get(web.channel, "adapter");
  const context = new ContextContainer();
  context.set(SessionKey, session);
  const fold = (type: string, data: object) => {
    const fact = { type, scope, data };
    foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
    return fact;
  };
  const emit = (fact: { type: string }) => contextStorage.run(context, () =>
    adapter[fact.type](fact, { view, state, session, channel: { state }, waitUntil() {} }));
  fold("turn.started", { turnId, cause: { deliveryId: "start" } });
  fold("call.requested", { callId, owner: { runId: "model" }, capability: { kind: "tool", name: "connector_execute_action" } });
  const request = { kind: "approval", prompt: "Send the report?", options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] };
  const opened = fold("interaction.opened", { interactionId, subject: { callId }, request });
  await emit(opened);
  await goalsHook.events["interaction.opened"]!(opened as never, { session, view: snapshotOf(view) } as never);
  await emit(fold("turn.paused", { turnId, awaiting: [{ interactionId }] }));
  const waiting = async () => (await db.query.reminder.findFirst({ where: { id: row.id } }))?.board?.approval;
  assert.equal(await waiting(), request.prompt);
  as(guest);
  const msg = randomUUID();
  assert.equal((await post("yes, approve it", {}, msg)).status, 200);
  const queued = inbox[2];
  assert.equal(queued.address, threadId);
  assert.equal(queued.auth.principalId, guest);
  assert.equal(queued.answerText, "");
  assert.equal(queued.answers, undefined);
  assert.match(String(queued.context), /Bo.*added colleague.*Ada/);
  assert.equal(isSteeringDelivery(queued, { principal: principalOf(current) }, { heldOnPerson: true }), false);
  assert.equal(isSteeringDelivery(queued, { principal: principalOf(queued.auth) }), true);
  const before = await get("&watch=" + msg);
  assert.deepEqual(before.pending, [msg]);
  assert.equal(before.goalId, row.id);
  assert.deepEqual(before.messages.at(-1).metadata.author, { memberId: joined, name: "Bo", me: true });
  assert.equal(before.messages[0].metadata.author.me, false);
  const answer = { interactionId, optionId: "approve" };
  for (const metadata of [{ answer }, { alwaysApprove: "s.i" }, { budgetInteraction: "s.i", budgetMicros: "1" },
    { batchInteraction: "s.i", batchSelection: "0", batchPreview: "[]" }, { run: "other" }]) {
    assert.equal((await post(clickMessage(interactionId, "Approve"), metadata)).status, 403);
  }
  for (const text of ["Approve", "1", "yes"]) {
    await post(text);
    const delivery = await adapter.deliver(inbox.at(-1), { state, session });
    assert.equal(delivery.message, text);
    assert.equal(delivery.answers, undefined);
  }
  assert.equal(await waiting(), request.prompt);
  assert.ok(inbox.every(item => !item.answers));
  as(actor.userId);
  assert.equal((await post(clickMessage(interactionId, "Approve"), { answer })).status, 200);
  assert.deepEqual(inbox.at(-1)?.answers, [answer]);
  const settled = fold("interaction.settled", { interactionId, outcome: "accepted", response: answer });
  await emit(settled);
  await goalsHook.events["interaction.settled"]!(settled as never, { session, view: snapshotOf(view) } as never);
  assert.equal(await waiting(), undefined);
  const delivered = await adapter.deliver(queued, { state, session });
  assert.equal(delivered.message, "yes, approve it");
  await web.postWebGoalReply(threadId, "after", "I have read Bo's message.");
  as(guest);
  assert.equal((await get()).messages.at(-1).id, "after");
  for (const other of [f.third, f.outside]) {
    as(other);
    assert.deepEqual((await get()).messages, []);
  }
  await f.people();
  as(guest);
  assert.deepEqual((await get()).messages, []);
  await assert.rejects(requireMember({ current: queued.auth }));
  await post("private again");
  assert.equal(inbox.at(-1)?.address, webConversationThreadId(joined, f.conversation));
  assert.deepEqual(await f.people(joined), { ok: false, error: "conflict" });
});

test("only owner presence silences notices, questions and Stop stay with their respective speakers", async t => {
  const f = await sharing(t);
  const { row, actor, guest, joined, threadId, post, save, call, get } = f;
  await f.people(joined);
  f.emails.length = 0;
  await setGoalApproval(actor, "How many?", "question");
  await save("prompt:", { id: "ask", question: true });
  f.as(guest);
  await get();
  const id = randomUUID();
  await post("Three", {}, id);
  assert.equal(f.inbox[0].message, "Three");
  assert.equal(f.inbox[0].answers, undefined);
  assert.deepEqual(await listGoalQuestions({ organizationId: f.orgId, userId: guest }), []);
  assert.equal((await listGoalQuestions(actor)).length, 1);
  await notifyWebGoal(row.id, "waiting");
  assert.equal(f.emails.length, 1);
  const active = (memberId: string) => save("active:", { sessionId: f.sessionId, turnId: "running", memberId,
    messageId: id, since: Date.now(), receipts: [f.sessionId + ":" + id] });
  const stop = () => call("DELETE", undefined, "&messageId=" + id);
  await active(actor.memberId);
  assert.equal((await stop()).status, 403);
  assert.equal((await get()).running, undefined);
  await active(joined);
  assert.equal((await get()).running.messageId, id);
  assert.equal((await stop()).status, 202);
  f.as(actor.userId);
  assert.equal((await stop()).status, 202);
  await get();
  await notifyWebGoal(row.id, "waiting");
  assert.equal(f.emails.length, 1);
  await post("Four");
  assert.deepEqual(f.inbox.at(-1)?.answers, [{ interactionId: "ask", text: "Four" }]);
  f.as(guest);
  for (const [action, error] of [["pause", "goal_paused"], ["stop", "goal_finished"]] as const) {
    await changeGoal(actor, row.id, { action });
    assert.equal((await get()).goalId, row.id);
    const rejected = await post("More");
    assert.equal(rejected.status, 409);
    assert.equal(JSON.parse(rejected.body).error, error);
  }
  await f.people();
  assert.equal((await stop()).status, 409);
  assert.equal(f.cancelled.length, 2);
  assert.deepEqual((await get()).messages, []);
  assert.ok(threadId.startsWith("web:"));
});

test("a participant cannot open an interaction, even for sign-in or a budget", async t => {
  const f = await sharing(t);
  await f.people(f.joined);
  f.as(f.guest);
  const adapter = Reflect.get(f.web.channel, "adapter");
  for (const kind of ["approval", "sign-in", "budget", "question"]) {
    await f.post("Try " + kind);
    const current = f.inbox.at(-1)!.auth;
    const session = { id: f.sessionId, auth: { current }, turn: { id: randomUUID() } };
    const cancel = t.mock.fn();
    const event = { data: { interactionId: randomUUID(), request: { kind, prompt: "Hidden", link: { url: "https://private.example" } } } };
    await goalsHook.events["interaction.opened"]!(event as never, { session, cancel } as never);
    assert.equal(cancel.mock.callCount(), 1);
    const context = new ContextContainer();
    context.set(SessionKey, { ...session, sessionId: f.sessionId });
    await contextStorage.run(context, () => adapter["interaction.opened"](event, { state: {}, session, view: emptySessionView() }));
    const history = await f.get();
    assert.match(history.messages.at(-1).parts[0].text, /只有 Ada/);
    assert.doesNotMatch(JSON.stringify(history), /Hidden|private.example|waka-answers/);
  }
});
