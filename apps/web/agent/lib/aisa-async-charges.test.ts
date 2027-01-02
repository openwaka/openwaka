import {
  claimDueAisaAsyncJobs, db, grantManualCredits, readAvailableCredits, readCreditBalance, recordAisaAsyncJob, tables,
} from "@waka/db";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";

import { emptySessionView } from "eve/events";

import { startJob } from "../../lib/jobs";
import credits from "../hooks/credits";
import { aisaTools } from "../tools/aisa";
import { parseAisaSettlement, registerAisaAsyncJob, settleAisaAsyncJob } from "./aisa-async-charges";
import { pollAisaAsyncJobs } from "./aisa-async-poll";
import { aloneInBackground } from "./aisa-background-fixture";
import type { AisaBatchCall } from "./aisa-router";
import { deliverStoppedVideos } from "./aisa-video-delivery";
import { RefusedDelivery } from "./final-reply";
import { creditNotice } from "./credit-notice";
import { acquireOrRenewLowBalanceLease, MAX_CHARGE_MICROS, recordTurnCharge, reserveAisaCredits } from "./turn-credits";
import { teamsWorkspace } from "./teams-room-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { loadWebChannel } from "./web-channel-fixture";
import { memberAuth } from "./whatsapp-auth";

function billing(t: TestContext, markup = "1") {
  const before = { billing: process.env.WAKA_BILLING, markup: process.env.WAKA_CREDIT_MARKUP };
  t.after(() => {
    for (const [key, value] of [["WAKA_BILLING", before.billing], ["WAKA_CREDIT_MARKUP", before.markup]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.WAKA_BILLING = "1";
  process.env.WAKA_CREDIT_MARKUP = markup;
}

async function team(t: TestContext, credits = 1_000_000) {
  const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Async jobs", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  if (credits > 0) await grantManualCredits(orgId, BigInt(credits));
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  const auth = { current: memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: `web:${memberId}:chat` }) };
  return { orgId, userId, memberId, auth };
}

function warnings(t: TestContext) {
  const lines: Record<string, unknown>[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    try {
      lines.push(JSON.parse(String(args[0])));
    } catch {
      // Not a structured record.
    }
  });
  return lines;
}

const job = (id: string) => db.query.aisaAsyncJob.findFirst({ where: { jobId: id } });
const charges = (orgId: string) => db.query.message.findMany({ where: { organizationId: orgId, role: "assistant" }, columns: { id: true, turnId: true, chatId: true, costMicrosUsd: true } });
const submit = (orgId: string, jobId: string, heldMicros: number, anchorMessageId: string | null = null, readCall: { tool: string; arguments: Record<string, unknown> } | null = null) =>
  recordAisaAsyncJob({ jobId, organizationId: orgId, anchorMessageId, heldMicros: BigInt(heldMicros), readCall });
const age = (jobId: string, interval: string) => db.execute(sql`
  UPDATE aisa_async_job SET "createdAt" = now() - ${interval}::interval, "nextPollAt" = CASE WHEN "readCall" IS NULL THEN NULL ELSE now() - interval '1 second' END WHERE "jobId" = ${jobId}
`);

test("reads a job settlement and rejects anything it cannot charge exactly", () => {
  const read = { tool: "video.get", arguments: { id: "video_task_1" } };
  assert.deepEqual(parseAisaSettlement({ status: "pending", job_id: "video_task_1", action: "submit", authorized_micros_usd: 120_000, read_call: read }), {
    status: "pending", jobId: "video_task_1", action: "submit", authorizedMicros: 120_000, chargedMicros: null, readCall: read, readCallRejected: false,
  });
  // Only a submission carries the call the background read repeats; a cancellation offered elsewhere is never stored.
  assert.equal(parseAisaSettlement({ status: "pending", job_id: "j", action: "read", read_call: read })?.readCall, null);
  const rejected = parseAisaSettlement({ status: "pending", job_id: "j", action: "submit", read_call: { tool: "bad tool", arguments: {} } });
  assert.deepEqual([rejected?.readCall, rejected?.readCallRejected], [null, true]);
  assert.equal(parseAisaSettlement({ status: "pending", job_id: "j", action: "submit" })?.readCallRejected, false);
  // An older router names no action: the job is neither recorded nor attributed.
  assert.equal(parseAisaSettlement({ status: "pending", job_id: "j" })?.action, null);
  assert.equal(parseAisaSettlement({ status: "settled", job_id: "j", charged_micros_usd: 0 })?.chargedMicros, 0);
  for (const charged of [undefined, -1, 1.5, "7", MAX_CHARGE_MICROS + 1, 2 ** 60]) {
    assert.equal(parseAisaSettlement({ status: "settled", job_id: "j", charged_micros_usd: charged })?.chargedMicros, "invalid");
  }
  for (const value of [null, {}, { status: "done", job_id: "j" }, { status: "pending", job_id: " " }, { status: "pending" }]) {
    assert.equal(parseAisaSettlement(value), null);
  }
});

test("a temporary quote and a submitted job share one balance with independent rounding", async t => {
  billing(t, "1.5");
  const { orgId, auth } = await team(t, 100);
  const holdId = randomUUID();
  const reserve = (micros: number) => reserveAisaCredits({ orgId, holdId: randomUUID(), micros: BigInt(micros) });
  assert.equal((await reserveAisaCredits({ orgId, holdId, micros: BigInt(90) })).ok, true);
  const jobId = randomUUID();
  const turn = { auth, sessionId: randomUUID(), turnId: randomUUID(), jobId, heldMicros: 40, readCall: null };
  assert.equal(await registerAisaAsyncJob({ ...turn, transfer: { holdId, remaining: BigInt(30) } }), true);
  assert.deepEqual(await readAvailableCredits(orgId), { balance: BigInt(100), held: BigInt(90), available: BigInt(10) });
  assert.equal((await reserve(11)).ok, false);
  assert.equal((await reserve(10)).ok, true);
  assert.equal((await readAvailableCredits(orgId)).available, BigInt(0));
  assert.equal(await readCreditBalance(orgId), BigInt(100));
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${"aisa-credit-hold:" + orgId}`);
});

test("a job belongs to the team that submitted it, and its hold comes out of what the team can spend", async (t) => {
  billing(t, "1.5");
  const { orgId } = await team(t, 10);
  const other = await team(t, 10);
  const jobId = "job-" + randomUUID();
  assert.equal(await submit(orgId, jobId, 1), true);
  // A second record of the same job, by the same team or another, changes nothing.
  assert.equal(await submit(other.orgId, jobId, 5), false);
  assert.equal((await job(jobId))?.organizationId, orgId);
  assert.equal(await submit(orgId, "job-" + randomUUID(), 1), true);
  // Each hold is marked up and rounded on its own, the way its charge will be: 2 + 2, not round(3).
  assert.deepEqual(await readAvailableCredits(orgId), { balance: BigInt(10), held: BigInt(4), available: BigInt(6) });
  assert.deepEqual(await readAvailableCredits(other.orgId), { balance: BigInt(10), held: BigInt(0), available: BigInt(10) });
  // The balance itself is untouched until the job settles.
  assert.equal(await readCreditBalance(orgId), BigInt(10));
  await submit(orgId, "job-" + randomUUID(), 100);
  assert.equal((await readAvailableCredits(orgId)).available, BigInt(0));

  await assert.rejects(db.execute(sql`UPDATE aisa_async_job SET status = 'settled' WHERE "jobId" = ${jobId}`));
  await assert.rejects(db.execute(sql`UPDATE aisa_async_job SET "closedAt" = now() WHERE "jobId" = ${jobId}`));
  await assert.rejects(db.execute(sql`UPDATE aisa_async_job SET "heldMicros" = -1 WHERE "jobId" = ${jobId}`));
});

test("settles a job once, under the submitting turn, for its actual cost", async (t) => {
  billing(t, "1.25");
  const warns = warnings(t);
  const { orgId, auth } = await team(t, 1_000);
  const other = await team(t, 1_000);
  // The submitting turn has an ordinary charge, so its anchor exists.
  await recordTurnCharge({ auth, sessionId: "s", turnId: "t", chargeId: "model:0", costMicrosUsd: 8, markup: "1.25" });
  const [first] = await charges(orgId);
  const jobId = "job-" + randomUUID();
  await submit(orgId, jobId, 100, first.turnId);
  assert.equal((await readAvailableCredits(orgId)).available, BigInt(1_000 - 10 - 125));

  // Another team reading the job's final cost neither pays for it nor closes it.
  assert.equal(await settleAisaAsyncJob({ orgId: other.orgId, jobId, chargedMicros: 80, source: "chat" }), "foreign");
  assert.equal((await job(jobId))?.status, "pending");
  assert.equal(await readCreditBalance(other.orgId), BigInt(1_000));

  const notify = t.mock.fn(async () => true);
  const outcomes = await Promise.all([
    settleAisaAsyncJob({ orgId, jobId, chargedMicros: 80, source: "chat" }, notify),
    settleAisaAsyncJob({ orgId, jobId, chargedMicros: 80, source: "background" }, notify),
  ]);
  assert.deepEqual(outcomes.toSorted(), ["already_closed", "settled"]);
  assert.equal(await settleAisaAsyncJob({ orgId, jobId, chargedMicros: 80, source: "chat" }), "already_closed");
  const closed = await job(jobId);
  assert.deepEqual([closed?.status, closed?.chargedMicros, closed?.readCall, closed?.closedAt instanceof Date], ["settled", BigInt(80), null, true]);
  // One charge row for the job, on the submitting turn's anchor and chat; the hold is gone with it.
  const rows = await charges(orgId);
  assert.deepEqual(rows.map(row => row.costMicrosUsd).toSorted(), [8, 80]);
  assert.ok(rows.every(row => row.turnId === first.turnId && row.chatId === first.chatId));
  assert.deepEqual(await readAvailableCredits(orgId, db, "1.25"), { balance: BigInt(1_000 - 10 - 100), held: BigInt(0), available: BigInt(890) });

  // A settled job nobody recorded here (submitted before this existed, or its submission was lost) is never charged.
  assert.equal(await settleAisaAsyncJob({ orgId, jobId: "job-unknown", chargedMicros: 500, source: "chat" }), "orphan");
  assert.equal(await job("job-unknown"), undefined);
  assert.equal(await readCreditBalance(orgId), BigInt(890));
  assert.deepEqual(warns.map(line => line.reason), ["foreign_job", "orphan_settled"]);
});

test("charges the actual cost above the hold, stops at zero, and leaves a free or unreadable result uncharged", async (t) => {
  billing(t);
  const warns = warnings(t);
  const { orgId } = await team(t, 300);
  const over = "job-" + randomUUID(), short = "job-" + randomUUID(), free = "job-" + randomUUID(), bad = "job-" + randomUUID(), huge = "job-" + randomUUID();
  for (const id of [over, short, free, bad, huge]) await submit(orgId, id, 100);

  // The actual cost is charged in full even when it is above the hold.
  assert.equal(await settleAisaAsyncJob({ orgId, jobId: over, chargedMicros: 121, source: "chat" }), "settled");
  assert.equal(await readCreditBalance(orgId), BigInt(179));
  // The balance never goes negative: what it cannot cover is reported, not owed.
  assert.equal(await settleAisaAsyncJob({ orgId, jobId: short, chargedMicros: 200, source: "background" }), "settled");
  assert.equal(await readCreditBalance(orgId), BigInt(0));
  // A failed or cancelled job settles at zero: it closes and releases its hold without a charge row.
  assert.equal(await settleAisaAsyncJob({ orgId, jobId: free, chargedMicros: 0, source: "chat" }), "settled");
  assert.equal((await job(free))?.chargedMicros, BigInt(0));
  assert.deepEqual((await charges(orgId)).map(row => row.costMicrosUsd).toSorted((a, b) => a! - b!), [121, 200]);
  // The team's chat went with nothing to anchor to, so the charge sits on the unattributed chat.
  const chats = await db.query.chat.findMany({ where: { organizationId: orgId }, columns: { channelId: true } });
  assert.deepEqual(chats, [{ channelId: "billing:unattributed" }]);

  // A cost that cannot be read exactly leaves the job pending for a person to reconcile.
  assert.equal(await settleAisaAsyncJob({ orgId, jobId: bad, chargedMicros: "invalid", source: "chat" }), "invalid");
  assert.equal((await job(bad))?.status, "pending");
  // A charge that cannot be written rolls the close back with it: the job stays pending, not closed and unpaid.
  await grantManualCredits(orgId, BigInt(50));
  assert.equal(await settleAisaAsyncJob({ orgId, jobId: huge, chargedMicros: MAX_CHARGE_MICROS + 1, source: "chat" }), "failed");
  assert.equal((await job(huge))?.status, "pending");
  assert.equal(await readCreditBalance(orgId), BigInt(50));
  assert.deepEqual(warns.map(line => [line.reason, line.shortMicros]), [
    ["over_hold", undefined], ["over_hold", undefined], ["balance_short", 21], ["invalid_charge", undefined], ["settle_failed", undefined],
  ]);
});

test("a job keeps billing its team after the submitting member or chat is gone, and goes with the team", async (t) => {
  billing(t);
  const { orgId, auth } = await team(t, 1_000);
  await recordTurnCharge({ auth, sessionId: "s", turnId: "t", chargeId: "model:0", costMicrosUsd: 5, markup: "1" });
  const [first] = await charges(orgId);
  const jobId = "job-" + randomUUID();
  await submit(orgId, jobId, 100, first.turnId);
  await db.delete(tables.chat).where(eq(tables.chat.id, first.chatId));
  assert.equal((await job(jobId))?.anchorMessageId, null);
  assert.equal(await settleAisaAsyncJob({ orgId, jobId, chargedMicros: 70, source: "background" }), "settled");
  assert.equal(await readCreditBalance(orgId), BigInt(1_000 - 5 - 70));
  await submit(orgId, "job-" + randomUUID(), 1);
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  assert.equal(await job(jobId), undefined);
});

test("credits held by unsettled jobs block new spending without counting as an empty balance", async (t) => {
  billing(t);
  const { orgId, userId, memberId } = await team(t, 600_000);
  await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, userId));
  const jobId = "job-" + randomUUID();
  await submit(orgId, jobId, 200_000);
  // 400,000 left to spend: under the low-balance line although the balance itself is above it.
  assert.deepEqual(await acquireOrRenewLowBalanceLease({ orgId, sessionId: "s", turnId: "t" }), { status: "acquired", balance: BigInt(400_000), heldByJobs: false });
  const hold = await reserveAisaCredits({ orgId, holdId: "h", micros: BigInt(400_001) });
  assert.deepEqual([hold.ok, hold.balance, hold.jobHeld], [false, BigInt(400_000), BigInt(200_000)]);
  assert.equal((await reserveAisaCredits({ orgId, holdId: "h", micros: BigInt(400_000) })).ok, true);

  await submit(orgId, "job-" + randomUUID(), 400_000);
  assert.deepEqual(await acquireOrRenewLowBalanceLease({ orgId, sessionId: "s", turnId: "t" }), { status: "exhausted", balance: BigInt(0), heldByJobs: true });
  const event = { turnId: "turn", outcome: "cancelled" } as const;
  const scope = { orgId, userId, memberId };
  assert.equal(await creditNotice(event, scope, { view: emptySessionView() }), "你的团队剩余积分已被进行中的任务或定时发布的帖子暂时占用。请等它们完成后重试，或联系管理员充值。");
  assert.match(await creditNotice(event, scope, { webMember: { role: "admin", locale: "en" } }) ?? "", /held by tasks still in progress or scheduled posts.*\[Billing\]\(\/billing\)/);

  // Settling releases the hold; an empty balance is then the ordinary out-of-credits case.
  await settleAisaAsyncJob({ orgId, jobId, chargedMicros: 200_000, source: "chat" });
  assert.equal((await readAvailableCredits(orgId)).available, BigInt(0));
  await db.delete(tables.aisaAsyncJob).where(eq(tables.aisaAsyncJob.organizationId, orgId));
  await db.delete(tables.creditGrant).where(eq(tables.creditGrant.organizationId, orgId));
  assert.equal(await creditNotice(event, scope, { view: emptySessionView() }), "你的团队积分已用完。请联系管理员充值。充值后回来说一声「继续」。");
});

test("aisa_run records only the job its own team submits and charges it when a later read settles", async (t) => {
  billing(t);
  const warns = warnings(t);
  const { orgId, auth } = await team(t, 1_000_000);
  const other = await team(t, 1_000_000);
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", AISA_API_KEY: "test-aisa-key", AISA_MCP_URL: "https://aisa.test/mcp", WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1" };
  const jobId = "video_task_" + randomUUID().replaceAll("-", "").slice(0, 24);
  const readCall = { tool: "video.get", arguments: { id: jobId } };
  let results: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body ?? "{}"));
    const calls: { call_id: string; tool: string }[] = payload.params.arguments.calls;
    const body = payload.params.name === "batch_quote"
      ? calls.map(call => {
        const cost = call.tool === "video.create" ? 150_000 : 0;
        return { call_id: call.call_id, successful: true, data: { currency: "USD", estimated_cost_micros_usd: cost, max_cost_micros_usd: cost, estimate_kind: "exact", may_exceed_estimate: false } };
      })
      : results;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results: body } } }), { status: 200, headers: { "content-type": "application/json" } });
  });
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  type Out = { spentMicros: number; billedMicros: number };
  let step = 0;
  async function run(member: { auth: typeof auth }, sessionId: string, turnId: string, call: { tool: string; arguments: Record<string, unknown> }, reply: Record<string, unknown>) {
    return contextStorage.run(new ContextContainer(), async (): Promise<Out> => {
      const session = { id: sessionId, auth: member.auth };
      const ctx = (callId: string) => ({ callId, abortSignal: new AbortController().signal, session, approval: { approved: true } });
      const input = { calls: [call] };
      const quote = await aisaTools(env, [], session as never, turnId)!.aisa_quote.execute(input, ctx("q" + ++step) as never);
      const turnCalls = [{ callId: "q" + step, name: "aisa_quote", state: "completed", input, output: quote, turnId }] as never;
      results = [{ call_id: "c1", successful: true, customer_cost_micros_usd: 0, data: {}, ...reply }];
      return aisaTools(env, turnCalls, session as never, turnId)!.aisa_run.execute(input, ctx("r" + step) as never) as Promise<Out>;
    });
  }
  const create = { tool: "video.create", arguments: { prompt: "a wave" } };

  // The submission holds 120,000 upstream: that counts against the budget now and is charged to nobody yet.
  const submitted = await run({ auth }, "s1", "t1", create, { settlement: { status: "pending", job_id: jobId, action: "submit", authorized_micros_usd: 120_000, read_call: readCall } });
  assert.deepEqual([submitted.spentMicros, submitted.billedMicros], [120_000, 0]);
  const recorded = await job(jobId);
  assert.deepEqual([recorded?.organizationId, recorded?.heldMicros, recorded?.status, recorded?.readCall], [orgId, BigInt(120_000), "pending", readCall]);
  assert.ok(recorded?.anchorMessageId && recorded.nextPollAt);
  assert.deepEqual(await readAvailableCredits(orgId), { balance: BigInt(1_000_000), held: BigInt(120_000), available: BigInt(880_000) });

  // Reading the running job, however often, adds nothing to the budget and changes nothing.
  for (const turn of ["t2", "t3", "t4"]) {
    const pending = await run({ auth }, "s1", turn, readCall, { settlement: { status: "pending", job_id: jobId, action: "read", authorized_micros_usd: 120_000 } });
    assert.deepEqual([pending.spentMicros, pending.billedMicros], [0, 0]);
  }
  // Another team reading or cancelling the job is never taken for its owner, with or without a recorded submission.
  await run(other, "s2", "t1", readCall, { settlement: { status: "pending", job_id: jobId, action: "read", authorized_micros_usd: 120_000 } });
  await run(other, "s2", "t2", { tool: "video.cancel", arguments: { id: "video_task_other" } }, { settlement: { status: "pending", job_id: "video_task_other", action: "cancel", authorized_micros_usd: 120_000 } });
  // A job submitted before this existed, first seen running and then settled, is never charged.
  await run(other, "s2", "t3", readCall, { settlement: { status: "pending", job_id: "video_task_old", action: "read", authorized_micros_usd: 120_000 } });
  await run(other, "s2", "t4", readCall, { settlement: { status: "settled", job_id: "video_task_old", action: "read", authorized_micros_usd: 120_000, charged_micros_usd: 120_000 } });
  // A router that names no action records nothing, even for a submission.
  await run(other, "s2", "t5", create, { settlement: { status: "pending", job_id: "video_task_legacy", authorized_micros_usd: 120_000 } });
  await run(other, "s2", "t6", readCall, { settlement: { status: "settled", job_id: jobId, action: "read", charged_micros_usd: 90_000 } });
  assert.equal((await db.query.aisaAsyncJob.findMany({ where: { organizationId: other.orgId } })).length, 0);
  assert.equal(await readCreditBalance(other.orgId), BigInt(1_000_000));
  assert.equal((await job(jobId))?.status, "pending");

  // The owner's read of the settled job charges the final cost once, on the submitting turn.
  const settled = await run({ auth }, "s1", "t5", readCall, { settlement: { status: "settled", job_id: jobId, action: "read", authorized_micros_usd: 120_000, charged_micros_usd: 90_000 } });
  assert.deepEqual([settled.spentMicros, settled.billedMicros], [0, 0]);
  await run({ auth }, "s1", "t6", readCall, { settlement: { status: "settled", job_id: jobId, action: "read", charged_micros_usd: 90_000 } });
  assert.deepEqual(await readAvailableCredits(orgId), { balance: BigInt(910_000), held: BigInt(0), available: BigInt(910_000) });
  const rows = await charges(orgId);
  assert.deepEqual(rows.map(row => [row.costMicrosUsd, row.turnId]), [[90_000, recorded.anchorMessageId]]);

  // A submission that comes back already settled is recorded and charged in the same step.
  const instant = "video_task_" + randomUUID().replaceAll("-", "").slice(0, 24);
  const done = await run({ auth }, "s1", "t7", create, { settlement: { status: "settled", job_id: instant, action: "submit", authorized_micros_usd: 120_000, charged_micros_usd: 110_000 } });
  assert.equal(done.spentMicros, 120_000);
  assert.deepEqual([(await job(instant))?.status, await readCreditBalance(orgId)], ["settled", BigInt(800_000)]);
  // Without an upstream hold the quote stands in for it.
  const quoted = "video_task_" + randomUUID().replaceAll("-", "").slice(0, 24);
  await run({ auth }, "s1", "t8", create, { settlement: { status: "pending", job_id: quoted, action: "submit" } });
  assert.deepEqual([(await job(quoted))?.heldMicros, (await job(quoted))?.nextPollAt], [BigInt(150_000), null]);
  assert.deepEqual(warns.map(line => line.reason), ["orphan_settled", "foreign_job"]);
});

test("the background read settles jobs no turn finished reading, and closes the ones that never settle", async (t) => {
  await aloneInBackground(t);
  billing(t);
  // Social posts have their own tests, with an AIsa to read them from.
  t.mock.property(process, "env", { ...process.env, AISA_API_KEY: "" });
  const warns = warnings(t);
  const { orgId } = await team(t, 1_000_000);
  // Leave other tests' jobs out of this run's claims.
  await db.execute(sql`UPDATE aisa_async_job SET "nextPollAt" = NULL WHERE "organizationId" <> ${orgId} AND NOT starts_with("jobId", 'pst_')`);
  const ids = Array.from({ length: 6 }, (_, index) => `job-${index}-` + randomUUID());
  const [done, running, swapped, failing, stale, silent] = ids;
  for (const id of ids.slice(0, 5)) await submit(orgId, id, 100_000, null, { tool: "video.get", arguments: { id } });
  await submit(orgId, silent, 100_000);
  // Nothing is due in a job's first minute.
  assert.deepEqual(await pollAisaAsyncJobs(async () => assert.fail("no read expected")), { read: 0, settled: 0, expired: 0 });
  for (const id of [done, running, swapped, failing]) await age(id, "2 minutes");
  await age(stale, "24 hours 1 minute");
  await age(silent, "24 hours 30 minutes");

  const batches: AisaBatchCall[][] = [];
  const answer = (call: AisaBatchCall) => {
    const id = String(call.arguments.id);
    const settlement = (status: string, extra = {}) => ({ call_id: call.call_id, successful: true, customer_cost_micros_usd: 0, settlement: { status, job_id: id, action: "read", ...extra } });
    if (id === done) return { ...settlement("settled", { charged_micros_usd: 70_000 }), customer_cost_micros_usd: 3 };
    // An answer about some other job is never applied to the job that was read.
    if (id === swapped) return { ...settlement("settled", { charged_micros_usd: 70_000 }), settlement: { status: "settled", job_id: done, action: "read", charged_micros_usd: 70_000 } };
    if (id === failing) return { call_id: call.call_id, successful: false, error: { type: "upstream" } };
    return settlement("pending");
  };
  const timeoutsSeen: number[] = [];
  const batchUse = async (calls: AisaBatchCall[], { timeoutMs }: { timeoutMs: number }) => {
    timeoutsSeen.push(timeoutMs);
    batches.push(calls);
    // The upstream rejects the whole batch once; each job is then read on its own.
    if (batches.length === 1) return { status: "rejected" as const };
    return { status: "ok" as const, results: new Map(calls.map(call => [call.call_id, answer(call) as Record<string, unknown>])) };
  };
  assert.deepEqual(await pollAisaAsyncJobs(batchUse), { read: 5, settled: 1, expired: 1 });
  assert.deepEqual(batches.map(calls => calls.length), [5, 1, 1, 1, 1, 1]);
  assert.ok(batches.flat().every(call => call.tool === "video.get"));
  // The split reads get only what is left of the batch's one deadline.
  assert.ok(timeoutsSeen[0] === 45_000 && timeoutsSeen.slice(1).every(ms => ms > 0 && ms <= 45_000));
  assert.deepEqual(await Promise.all(ids.map(async id => (await job(id))?.status)), ["settled", "pending", "pending", "pending", "expired", "pending"]);
  assert.equal(await readCreditBalance(orgId), BigInt(930_000));
  // A claimed job is not due again until its next read: a second run right away reads nothing.
  assert.deepEqual(await pollAisaAsyncJobs(async () => assert.fail("no read expected")), { read: 0, settled: 0, expired: 0 });
  assert.deepEqual(await claimDueAisaAsyncJobs(20), []);
  // A job nothing can read waits an hour past the window, then closes and frees its hold.
  await age(silent, "25 hours 1 minute");
  assert.deepEqual(await pollAisaAsyncJobs(batchUse), { read: 0, settled: 0, expired: 1 });
  assert.equal((await readAvailableCredits(orgId)).held, BigInt(300_000));
  // A late settlement of a closed job is not charged.
  assert.equal(await settleAisaAsyncJob({ orgId, jobId: stale, chargedMicros: 70_000, source: "chat" }), "already_closed");
  assert.equal(await readCreditBalance(orgId), BigInt(930_000));
  assert.deepEqual(warns.map(line => [line.reason, line.jobId]), [["poll_charged", done], ["expired", stale], ["expired", silent]]);

  // Closed rows are dropped after the retention period.
  await db.execute(sql`UPDATE aisa_async_job SET "closedAt" = now() - interval '91 days' WHERE "jobId" = ${done}`);
  await pollAisaAsyncJobs(batchUse);
  assert.deepEqual([await job(done), (await job(stale))?.status], [undefined, "expired"]);
  // An upstream that does not answer is not asked again job by job: every job waits for its next read.
  for (const id of [running, swapped, failing]) await age(id, "3 hours");
  const timeouts: number[] = [];
  assert.deepEqual(await pollAisaAsyncJobs(async (calls, { timeoutMs }) => {
    timeouts.push(calls.length, timeoutMs);
    return { status: "unavailable" };
  }), { read: 3, settled: 0, expired: 0 });
  assert.deepEqual(timeouts, [3, 45_000]);
  process.env.WAKA_BILLING = "0";
  await age(running, "3 hours");
  assert.deepEqual(await pollAisaAsyncJobs(async () => assert.fail("no read expected")), { read: 0, settled: 0, expired: 0 });
});

async function videoTurn(t: TestContext, channel: "web" | "slack" | "teams" | "telegram" = "web") {
  billing(t);
  await aloneInBackground(t);
  const env = process.env;
  process.env = { ...env, CHANNEL_SECRET_KEY: randomUUID(), TELEGRAM_BOT_TOKEN: "123:test" };
  t.after(() => { process.env = env; });
  const teams = channel === "teams" ? await teamsWorkspace(t) : undefined;
  const room = teams ?? (channel === "slack" ? await slackWorkspace(t) : undefined);
  const { orgId, memberId, userId } = room ?? await team(t, 0);
  await grantManualCredits(orgId, BigInt(120_000));
  const conversation = randomUUID().replaceAll("-", "");
  const thread = `web:${memberId}:${conversation}`;
  if (channel === "web") {
    await startJob(memberId, conversation, { title: "A wave", service: null, taskId: null });
    await loadWebChannel();
  }
  const telegramUserId = Date.now().toString(), boundAt = new Date();
  if (channel === "telegram") await db.insert(tables.telegramBinding).values({ memberId, telegramUserId, boundAt });
  const auth = teams?.context("channel").session.auth ?? room?.makeContext("CPUBLIC").session.auth ?? {
    current: channel === "telegram" ? memberAuth("waka-telegram", { orgId, userId, memberId }, { telegramUserId, telegramBoundAt: boundAt.toISOString() })
      : memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: thread }),
  };
  const jobId = "video_task_" + randomUUID().replaceAll("-", "").slice(0, 24);
  const sessionId = randomUUID(), turnId = "turn_0";
  const readCall = { tool: "retrieveVideoGeneration", arguments: { task_id: jobId } };
  assert.ok(await registerAisaAsyncJob({ auth, sessionId, turnId, jobId, heldMicros: 120_000, readCall }));
  await age(jobId, "2 minutes");
  const cancel = t.mock.fn();
  const stop = async () => {
    await credits.events["model.requested"]!({ type: "model.requested", data: { owner: { turnId } } } as never,
      { session: { id: sessionId, auth }, view: emptySessionView(), cancel } as never);
    assert.ok(cancel.mock.callCount());
    const message = await creditNotice({ outcome: "cancelled", turnId } as never,
      { orgId, memberId, userId }, { sessionId, started: true });
    assert.match(message ?? "", /video was already submitted/);
  };
  const history = (id = thread) => db.query.chatStateLists.findMany({ where: { keyPrefix: "web", listKey: "msg-history:" + id } });
  const url = "https://example.com/wave.mp4";
  const data = { id: jobId, object: "video.generation", status: "completed", result: { content: { video_url: url } } };
  const poll = (answer: unknown = data, cost = 120_000) => pollAisaAsyncJobs(async calls => ({
    status: "ok", results: new Map(calls.map(call => [call.call_id, { successful: true, data: answer, customer_cost_micros_usd: 0,
      settlement: { status: "settled", job_id: jobId, action: "read", charged_micros_usd: cost } }])),
  }));
  t.after(async () => {
    await db.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix = 'web' AND list_key = ${"msg-history:" + thread}`);
    const anchor = (await job(jobId))?.anchorMessageId;
    await db.execute(sql`DELETE FROM chat_state_cache WHERE cache_key IN (${conversation}, ${jobId}, ${anchor ?? ""})`);
  });
  return { orgId, memberId, history, stop, poll, url, jobId, data, teams, telegramUserId, room };
}

for (const first of ["hold", "settlement"]) test("an interrupted video arrives once in its own web conversation after zero available credits at " + first, async t => {
  const { orgId, memberId, history, stop, poll, url } = await videoTurn(t);
  assert.equal((await readAvailableCredits(orgId)).available, BigInt(0));
  if (first === "hold") await stop();
  assert.equal((await poll()).settled, 1);
  assert.equal(await readCreditBalance(orgId), BigInt(0));
  if (first === "settlement") await stop();
  await Promise.all([poll(), poll()]);
  assert.equal((await charges(orgId)).length, 1);
  const replies = await history();
  assert.equal(replies.length, 1);
  assert.ok(replies[0].value.includes(url));
  assert.deepEqual(await history(`web:${memberId}:chat`), []);
});

test("a successful chat read can settle first and only an explicit refusal allows a second post", async t => {
  const { orgId, jobId, data, stop, history, poll } = await videoTurn(t);
  assert.equal(await settleAisaAsyncJob({ orgId, jobId, chargedMicros: 120_000, source: "chat", data }), "settled");
  await stop();
  const rejected = t.mock.fn(async () => { throw new RefusedDelivery("not sent"); });
  await deliverStoppedVideos(rejected);
  assert.equal(rejected.mock.callCount(), 1);
  await Promise.all([poll(), poll(), poll()]);
  assert.equal((await history()).length, 1);
  assert.equal((await charges(orgId)).length, 1);
});

test("no post after a normal turn, a temporary read error, or a changed destination", async t => {
  const { memberId, jobId, history, poll, stop } = await videoTurn(t);
  await pollAisaAsyncJobs(async () => ({ status: "unavailable" }));
  assert.equal((await job(jobId))?.status, "pending");
  assert.deepEqual(await history(), []);
  await age(jobId, "3 minutes");
  await poll();
  assert.deepEqual(await history(), []);
  await stop();
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  const send = t.mock.fn(async () => {});
  await deliverStoppedVideos(send);
  assert.equal(send.mock.callCount(), 0);
});

for (const cost of [0, 120_000]) test("a failed video reports whether credits were charged (" + cost + ")", async t => {
  const { history, stop, data, poll, orgId } = await videoTurn(t);
  await stop();
  await poll({ ...data, status: "failed", error: { message: "raw internal message" } }, cost);
  const replies = await history();
  assert.equal(replies.length, 1);
  assert.match(replies[0].value, cost ? /Credits were charged/ : /No credits were charged/);
  assert.doesNotMatch(replies[0].value, /raw internal message|wave\.mp4/);
  assert.equal((await charges(orgId)).length, cost ? 1 : 0);
});

test("Telegram gets the video once at the bound address", async t => {
  const { stop, poll, telegramUserId, url } = await videoTurn(t, "telegram");
  const posted: { chat_id: string; text: string }[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.match(input, /\/sendMessage$/);
    posted.push(JSON.parse(String(init.body)));
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
  await stop();
  await poll();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].chat_id, telegramUserId);
  assert.ok(posted[0].text.includes(url));
});

test("Teams receives the result as a reply to the original activity", async t => {
  const { stop, poll, teams, url } = await videoTurn(t, "teams");
  await stop();
  await poll();
  assert.equal(teams!.state.posts.length, 1);
  assert.match(teams!.state.posts[0].path, /activities\/root/);
  assert.ok(teams!.state.posts[0].text.includes(url));
});

test("Slack keeps the exact channel and reply timestamp", async t => {
  const { stop, poll, url } = await videoTurn(t, "slack");
  const fetch = globalThis.fetch;
  const posted: URLSearchParams[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).endsWith("/chat.postMessage")) return fetch(input, init);
    const raw = String(init?.body);
    posted.push(new URLSearchParams(raw.startsWith("{") ? JSON.parse(raw) : raw));
    return Response.json({ ok: true, ts: "234.567" });
  });
  await stop();
  await poll();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].get("channel"), "CPUBLIC");
  assert.equal(posted[0].get("thread_ts"), "123.456");
  assert.ok(posted[0].get("text")!.includes(url));
});

test("an unconfirmed delivery is retained without an automatic replay", async t => {
  const { stop, jobId, orgId, data } = await videoTurn(t, "telegram");
  await stop();
  await settleAisaAsyncJob({ orgId, jobId, chargedMicros: 120_000, source: "chat", data });
  const unknown = t.mock.fn(async () => { throw new Error("no receipt"); });
  await Promise.all([deliverStoppedVideos(unknown), deliverStoppedVideos(unknown)]);
  await deliverStoppedVideos(unknown);
  assert.equal(unknown.mock.callCount(), 1);
});

after(() => db.$client.end());
