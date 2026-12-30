import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { changeGoal, changeVisibleGoal, db, goalCheckCost, goalSpend, goalTalkSpend, grantManualCredits, listGoals, listOwnGoals, startGoal, tables, webConversationThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { MockLanguageModelV4 } from "ai/test";
import { eq, sql } from "drizzle-orm";
import { createAgent } from "eve/experimental/agent";
import { defineTool } from "eve/tools";
import { z } from "zod";
import credits from "../hooks/credits";
import goalsHook from "../hooks/goals";
import scheduled from "../hooks/scheduled";
import { goal as goalTool } from "../tools/goal";
import { registerAisaAsyncJob, settleAisaAsyncJob } from "./aisa-async-charges";
import { dispatchDueReminders } from "./scheduled-run";
import { sameInteractiveRequester } from "./tool-support";
import { chargeAnchorId, recordAisaCallCharge, recordTurnCharge } from "./turn-credits";
import { loadWebChannel } from "./web-channel-fixture";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

type Step = { tool?: string; input?: object; costUsd: number };

/** A model that follows `steps`, each at the price the gateway would report. */
function pricedModel(steps: Step[]) {
  let count = 0;
  return new MockLanguageModelV4({ doStream: async () => {
    const { tool, input = {}, costUsd } = steps[count++] ?? assert.fail("The model was called again.");
    return { stream: new ReadableStream({ start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
      if (tool) controller.enqueue({ type: "tool-call", toolCallId: "call" + count, toolName: tool, input: JSON.stringify(input) });
      else {
        controller.enqueue({ type: "text-start", id: "t" });
        controller.enqueue({ type: "text-delta", id: "t", delta: "Done" });
        controller.enqueue({ type: "text-end", id: "t" });
      }
      controller.enqueue({ type: "finish", finishReason: { unified: tool ? "tool-calls" : "stop", raw: "end" }, providerMetadata: { gateway: { cost: String(costUsd) } },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } });
      controller.close();
    } }) };
  } });
}

async function fixture(t: TestContext) {
  const orgId = await makeTestOrg(), userId = await makeTestUser(), memberId = `m-${orgId}-${userId}`;
  await makeTestMember(orgId, userId);
  const threadId = webConversationThreadId(memberId, "goal-" + randomUUID());
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_CREDIT_USD: "0.0025", WAKA_CREDIT_MARKUP: "1",
    RESEND_API_KEY: "", BETTER_AUTH_URL: "https://waka.example.test", BETTER_AUTH_SECRET: "local-test-secret-at-least-32-chars" });
  await grantManualCredits(orgId, BigInt(100_000_000));
  t.after(async () => {
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix='web' AND position(${memberId} in cache_key)>0`);
    await db.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix='web' AND position(${memberId} in list_key)>0`);
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
  });
  await loadWebChannel();
  const actor = { app: "web" as const, organizationId: orgId, userId, memberId, threadId };
  const owner = memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: threadId });
  /** What Waka posted by itself, such as the notice that a goal paused. */
  const posted = async () => (await db.select({ value: tables.chatStateLists.value }).from(tables.chatStateLists)
    .where(eq(tables.chatStateLists.listKey, "msg-history:" + threadId))).filter(({ value }) => value.includes("credit cap"));
  return { actor, owner, orgId, posted, spent: (id: string) => goalSpend(orgId, id), read: async (id: string) => (await listGoals(actor, id))[0]! };
}

type Session = ReturnType<ReturnType<typeof createAgent>["session"]>;

async function openCard(session: Session) {
  for (let i = 0; i < 400; i++) {
    const [card] = (await session.snapshot()).pending;
    if (card) return card.interactionId;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail("no card opened");
}

const send = defineTool({ description: "Send", inputSchema: z.object({}), execute: () => "sent",
  approval: { request: () => "user-approval" as const, prompt: () => "Send?",
    response: ({ request, response }) => sameInteractiveRequester(request.principal, response.principal) ? { status: "allowed" } : { status: "rejected", reason: "Another person" } } });

for (const full of [false, true]) test("work that a check goes on with after a late approval belongs to that check" + (full ? ", and a full cap stops it" : ""), async t => {
  const { actor, owner, orgId, posted, spent, read } = await fixture(t);
  const row = await startGoal(actor, { title: "Orders", instruction: "Count orders", plan: ["Count"], capMicros: BigInt(5_000) });
  const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async job => { jobs.push(job); }, row.nextRunAt!, { reminderIds: [row.id] });
  const model = pricedModel([{ tool: "send", costUsd: full ? 0.006 : 0.001 }, { costUsd: 0.002 }]);
  const agent = createAgent({ model, hooks: [credits, scheduled, goalsHook], tools: { send } });
  t.after(() => agent.close());
  const session = agent.session(randomUUID());
  await session.send("Continue the goal", { auth: jobs[0]!.auth });
  const interactionId = await openCard(session);
  assert.equal(await spent(row.id), BigInt(full ? 6_000 : 1_000));
  // Hours later the owner answers as themselves, not as the check.
  await db.update(tables.message).set({ createdAt: sql`"createdAt" - interval '5 hours'` }).where(eq(tables.message.organizationId, orgId));
  const answered = await session.respond([{ interactionId, optionId: "approve" }], { auth: owner });
  await answered.result();
  assert.equal(model.doStreamCalls.length, full ? 1 : 2);
  assert.equal(await spent(row.id), BigInt(full ? 6_000 : 3_000));
  assert.equal((await read(row.id)).status, full ? "paused" : "active");
  assert.equal((await posted()).length, full ? 1 : 0);
  assert.equal(await goalTalkSpend(orgId, row.id), BigInt(0));
});

const proposal = { action: "start", title: "Orders", doneWhen: "Count orders", plan: ["Count"], capCredits: 2 };

for (const end of ["cap", "finish", "stop"] as const) test("the work that begins with the approval counts, the talk around it does not: " + end, async t => {
  const { actor, owner, orgId, posted, spent, read } = await fixture(t);
  const late = randomUUID(), later = randomUUID();
  const job = (jobId: string, sessionId: string) => registerAisaAsyncJob({ auth: { current: owner }, sessionId, turnId: "turn_0", jobId, heldMicros: 700, readCall: null });
  const work = defineTool({ description: "Work", inputSchema: z.object({}), async execute(_, ctx) {
    const turn = { auth: ctx.session.auth, sessionId: ctx.session.id, turnId: ctx.session.turn.id };
    await recordAisaCallCharge({ ...turn, callId: "lookup", billedMicros: 500 });
    await job(later, ctx.session.id);
    // The browser works in a session of its own.
    const session = { id: "child", auth: ctx.session.auth, parent: { callId: "call", rootSessionId: ctx.session.id, sessionId: ctx.session.id, turn: ctx.session.turn } };
    for (let i = 0; i < 2; i++) await credits.events["turn.started"]!({ data: { turnId: "browse", cause: {} } } as never, { session, cancel: assert.fail } as never);
    await recordTurnCharge({ ...turn, sessionId: "child", turnId: "browse", chargeId: "model:run", costMicrosUsd: 1_000 });
    const [goal] = await listOwnGoals(actor);
    if (end === "finish") await changeGoal(actor, goal!.id, { action: "finish", result: "12 orders" });
    if (end === "stop") await changeVisibleGoal(actor, goal!.id, { action: "stop" });
    return "ok";
  } });
  const model = pricedModel([{ tool: "goal", input: proposal, costUsd: 0.004 }, { tool: "work", costUsd: 0.006 }, { costUsd: 0.002 }]);
  const agent = createAgent({ model, hooks: [credits, scheduled, goalsHook], tools: { goal: goalTool, work } });
  t.after(() => agent.close());
  const session = agent.session(randomUUID());
  await session.send("Count my orders", { auth: owner });
  const interactionId = await openCard(session);
  assert.ok(await job(late, session.id));
  await (await session.respond([{ interactionId, optionId: "approve" }], { auth: owner })).result();
  const [row] = await listOwnGoals(actor);
  assert.ok(row);
  assert.equal(model.doStreamCalls.length, 3, "the first work always finishes");
  assert.equal(await spent(row.id), BigInt(9_500), "two model calls, one lookup and the browser");
  assert.equal(await goalTalkSpend(orgId, row.id), BigInt(4_000), "the call that wrote the plan");
  assert.equal((await read(row.id)).status, { cap: "paused", finish: "completed", stop: "cancelled" }[end]);
  assert.equal((await posted()).length, end === "cap" ? 1 : 0);

  // Both jobs settle after the approval. Only one was submitted after it.
  for (const jobId of [late, later]) assert.equal(await settleAisaAsyncJob({ orgId, jobId, chargedMicros: 700, source: "background" }), "settled");
  assert.equal(await spent(row.id), BigInt(10_200));
  assert.equal(await goalTalkSpend(orgId, row.id), BigInt(4_700));
  const message = { auth: { current: owner }, sessionId: session.id, turnId: "turn_1", chargeId: "model:run", costMicrosUsd: 300 };
  for (let i = 0; i < 2; i++) await recordTurnCharge(message);
  assert.equal(await spent(row.id), BigInt(10_200));
  assert.equal(await goalTalkSpend(orgId, row.id), BigInt(5_000));
  assert.equal(await goalCheckCost(orgId, row.id), null);
  if (end !== "cap") return;
  await assert.rejects(changeVisibleGoal(actor, row.id, { action: "cap", capMicros: BigInt(10_200) }));
  assert.equal((await changeVisibleGoal(actor, row.id, { action: "cap", capMicros: BigInt(20_000) })).status, "active");
  // A goal from before the start was recorded keeps its numbers.
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, row.id));
  assert.equal(await spent(row.id), BigInt(0));
  assert.equal(await goalTalkSpend(orgId, row.id), null);
});

for (const state of ["active", "pause", "stop", "cap"] as const) test("concurrent dispatchers claim a due web check once: " + state, async t => {
  const { actor, owner, spent, read } = await fixture(t);
  const auth = { current: owner };
  const row = await startGoal(actor, { title: "Orders", instruction: "Count orders", plan: ["Count"],
    capMicros: BigInt(5_000), turn: state === "active" ? undefined : chargeAnchorId(auth, "session", "start")! });
  if (state === "pause" || state === "stop") await changeVisibleGoal(actor, row.id, { action: state });
  const initial = state === "cap" ? 5_000 : 500;
  await recordTurnCharge({ auth, sessionId: "session", turnId: "start", chargeId: "model:start", costMicrosUsd: initial });
  const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  const dispatch = () => dispatchDueReminders(async job => { jobs.push(job); }, row.nextRunAt!, { reminderIds: [row.id] });
  await Promise.all([dispatch(), dispatch()]);
  assert.equal(jobs.length, state === "active" ? 1 : 0);
  if (state === "cap") assert.equal((await read(row.id)).status, "paused");
  if (state === "active") {
    const charge = { auth: { current: jobs[0]!.auth }, sessionId: "session", turnId: "check", chargeId: "model:check", costMicrosUsd: 900 };
    await recordTurnCharge(charge);
    await recordTurnCharge(charge);
  }
  assert.equal(await spent(row.id), BigInt(state === "active" ? 900 : initial));
});
