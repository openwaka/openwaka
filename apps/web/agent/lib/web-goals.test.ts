import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { changeGoal, claimGoalGrants, db, grantManualCredits, parseWebThreadId, setGoalApproval, startGoal, tables, webConversationThreadId, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { creditsToMicros } from "../../lib/billing-model";
import { goalPlan } from "../../lib/goal-plan";
import { LOCALES } from "../../lib/locale";
import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import credits from "../hooks/credits";
import { goal } from "../tools/goal";
import { approvalCard } from "./approval-fixture";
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

test("the page reads the plan card of the main chat in every language, and the goal starts apart from it with the cap the person chose", async t => {
  const { orgId, userId, memberId } = await fixture(t);
  Object.assign(process.env, { WAKA_FLAG_WEB_GOALS: "1", WAKA_CREDIT_USD: "0.0025" });
  const [account] = await db.insert(tables.connection).values({
    organizationId: orgId, provider: "gmail", accountLabel: "Orders", ownerMemberId: memberId,
    connectedAccountId: "orders", remoteUserId: "user", providerConfigId: "pc", remoteProjectId: orgId,
    status: "active", connectedByUserId: userId,
  }).returning();
  const context = (thread: string, attributes = {}) => ({ session: { id: "session", auth: { current: memberAuth("waka-web", { orgId, memberId, userId }, { webThreadId: thread, ...attributes }) } } });
  const main = webThreadId(memberId);
  const proposal = { title: "Orders", doneWhen: "Both counts match", plan: ["Count", "Count again"], capCredits: 300 };
  const plan = { title: "Orders", doneWhen: proposal.doneWhen, steps: proposal.plan, cap: 300 };
  for (const locale of LOCALES) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
    const plain = approvalCard(goal, { action: "start", ...proposal }, context(main));
    assert.equal(await plain.request(), "user-approval");
    assert.deepEqual(goalPlan(plain.prompt()), { ...plan, locale, shared: false, accounts: [] });
    await plain.answer("deny");
    const card = approvalCard(goal, { action: "start", ...proposal, visibility: "org", connectionIds: [account!.id] }, context(main));
    const chosen = (goalCap: string) => context(main, { goalCap }).session.auth.current;
    for (const cap of ["0", "2.5", "-1", "many"]) {
      assert.equal(await card.request(), "user-approval");
      assert.equal((await card.answer("approve", chosen(cap))).status, "rejected", cap);
      await card.answer("deny");
    }
    assert.equal(await card.request(), "user-approval");
    const [shown] = await db.query.connection.findMany({ where: { id: account!.id }, columns: { accountLabel: true } });
    assert.deepEqual(goalPlan(card.prompt()), { ...plan, locale, shared: true, accounts: [{ provider: "gmail", label: shown!.accountLabel }] });
    assert.equal((await card.answer("approve", chosen("2500"))).status, "allowed");
    const { path } = await card.execute();
    const row = await db.query.reminder.findFirst({ where: { id: String(path).replace("/goals/", "") }, with: { chat: true } });
    assert.equal(row?.capMicros, BigInt(creditsToMicros(2500, "0.0025")));
    assert.match(parseWebThreadId(row!.chat!.channelId)?.conversation ?? "", /^goal-/);
    // Only the card that starts a goal offers this.
    const change = approvalCard(goal, { action: "cap", capCredits: 3000 }, context(row!.chat!.channelId));
    assert.equal(await change.request(), "user-approval");
    assert.equal(goalPlan(change.prompt()), null);
    assert.equal((await change.answer("approve", chosen("9000"))).status, "rejected");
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
