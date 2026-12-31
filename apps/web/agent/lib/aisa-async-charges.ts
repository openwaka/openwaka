import {
  UNATTRIBUTED_CHARGE_CHANNEL, asyncChargeId, billingEnabled, closeAisaAsyncJob, ensureChat, holdSocialPost, lockAisaAsyncJob,
  readCreditMarkup, recordAisaAsyncJob, transaction, type AisaAsyncReadCall,
} from "@waka/db";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { notifyCreditBalance } from "../../lib/api/billing-balance";
import { keepVideoResult } from "./aisa-video-delivery";
import { record, type MemberAuth } from "./tool-support";
import { MAX_CHARGE_MICROS, ensureChargeAnchor, reduceAisaHold, sendSpendNotification, turnChargeAnchor, writeChargeRow } from "./turn-credits";

export type AisaSettlement = {
  status: "pending" | "settled";
  jobId: string;
  action: "submit" | "read" | "cancel" | null;
  /** The upstream hold, when the response reports one. */
  authorizedMicros: number | null;
  /** The final cost. `invalid` marks a settled job whose cost is missing, malformed or above what one charge row holds. */
  chargedMicros: number | "invalid" | null;
  readCall: AisaAsyncReadCall | null;
  /** A submission offered a read call this code would not store, so the background read cannot follow the job. */
  readCallRejected: boolean;
};

function amount(value: unknown) {
  // A cost above one charge row's ceiling is never truncated or split: the job stays pending and is reported.
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_CHARGE_MICROS ? value : null;
}

/** Read the job a batch result submitted, read or cancelled. Anything malformed reads as no job. */
export function parseAisaSettlement(value: unknown): AisaSettlement | null {
  const entry = record(value);
  const jobId = typeof entry?.job_id === "string" ? entry.job_id.trim() : "";
  if (!entry || !jobId || jobId.length > 200 || (entry.status !== "pending" && entry.status !== "settled")) return null;
  const action = entry.action === "submit" || entry.action === "read" || entry.action === "cancel" ? entry.action : null;
  const call = record(entry.read_call);
  const args = record(call?.arguments);
  const readCall = action === "submit" && typeof call?.tool === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(call.tool) && args
    ? { tool: call.tool, arguments: args } : null;
  return {
    status: entry.status, jobId, action, readCall, readCallRejected: action === "submit" && entry.read_call != null && !readCall,
    authorizedMicros: amount(entry.authorized_micros_usd),
    chargedMicros: entry.status === "settled" ? amount(entry.charged_micros_usd) ?? "invalid" : null,
  };
}

type Reason = "read_call_rejected" | "expired" | "orphan_settled" | "foreign_job" | "over_hold" | "balance_short" | "poll_charged" | "invalid_charge" | "record_failed" | "settle_failed"
  | "cost_missing" | "post_outcome_unknown" | "post_charge_missing" | "post_gone";

/** Restricted server-side reconciliation record for a job or call whose charge needs a person. Never logs prompts or secrets. */
export function logUnreconciledAisaJob(reason: Reason, entry: { orgId: string | null; jobId: string | null; callId?: string; operation?: string; heldMicros?: bigint | number | null; chargedMicros?: number | null; shortMicros?: bigint }) {
  console.warn(JSON.stringify({
    event: "waka.billing.aisa_unreconciled",
    reason,
    orgId: entry.orgId,
    jobId: entry.jobId,
    ...(entry.callId && { callId: entry.callId, operation: entry.operation }),
    heldMicros: entry.heldMicros == null ? null : Number(entry.heldMicros),
    chargedMicros: entry.chargedMicros ?? null,
    ...(entry.shortMicros !== undefined && { shortMicros: Number(entry.shortMicros) }),
  }));
}

/**
 * Record the job a turn just submitted, owned by that turn's team and joined to the turn's charge anchor.
 * A failure is reported and swallowed: the batch's own charges must still be recorded.
 */
export async function registerAisaAsyncJob(input: {
  auth: MemberAuth;
  sessionId: string;
  turnId: string;
  jobId: string;
  heldMicros: number;
  readCall: AisaAsyncReadCall | null;
  /** Replace the submitted share of the temporary quote in the same transaction as the job. */
  transfer?: { holdId: string; remaining: bigint };
  /** When a social post is due. Only a post has it, and only a post can be submitted again. */
  dueAt?: Date;
}): Promise<boolean> {
  let orgId: string | null = null;
  try {
    const turn = await turnChargeAnchor(input.auth, input.sessionId, input.turnId);
    if (!turn) return false;
    orgId = turn.scope.orgId;
    const { scope, anchorId, chatId } = turn;
    const { dueAt } = input;
    return await transaction(async tx => {
      await ensureChargeAnchor(tx, { organizationId: scope.orgId, anchorId, chatId, userId: scope.userId });
      const job = { organizationId: scope.orgId, anchorMessageId: anchorId, heldMicros: BigInt(input.heldMicros) };
      const created = dueAt
        ? await holdSocialPost({ ...job, postId: input.jobId, dueAt }, tx)
        : await recordAisaAsyncJob({ ...job, jobId: input.jobId, readCall: input.readCall }, tx);
      if (dueAt && !created) throw new Error("This post cannot be held.");
      if (created && input.transfer) await reduceAisaHold(tx, scope.orgId, input.transfer.holdId, input.transfer.remaining);
      return created;
    });
  } catch {
    logUnreconciledAisaJob("record_failed", { orgId, jobId: input.jobId, heldMicros: input.heldMicros });
    return false;
  }
}

function band(micros: number) {
  if (micros === 0) return "free";
  if (micros <= 50_000) return "up_to_5c";
  if (micros <= 1_000_000) return "up_to_1usd";
  return "over_1usd";
}

export type AisaSettleOutcome = "settled" | "already_closed" | "orphan" | "foreign" | "invalid" | "failed";

/**
 * Charge a job's final cost to the team that submitted it, exactly once. The job's row is locked, closed and
 * charged in one transaction, so a crash or a concurrent settlement can neither drop the charge nor repeat it.
 * `orgId` is the team whose call or background read observed the settlement; it must be the job's owner.
 */
export async function settleAisaAsyncJob(input: {
  orgId: string;
  jobId: string;
  chargedMicros: number | "invalid";
  source: "chat" | "background";
  data?: unknown;
  /** The row's next read when a post was read. A post submitted or rescheduled since then is left alone. */
  nextPollAt?: Date | null;
}, notify = notifyCreditBalance): Promise<AisaSettleOutcome> {
  const { orgId, jobId, source } = input;
  if (input.chargedMicros === "invalid") {
    logUnreconciledAisaJob("invalid_charge", { orgId, jobId });
    return "invalid";
  }
  const chargedMicros = input.chargedMicros;
  try {
    const result = await transaction(async tx => {
      const job = await lockAisaAsyncJob(tx, jobId);
      if (!job) return { outcome: "orphan" as const };
      if (job.organizationId !== orgId) return { outcome: "foreign" as const };
      if (input.nextPollAt && job.nextPollAt?.getTime() !== input.nextPollAt.getTime()) return { outcome: "already_closed" as const };
      if (job.status !== "pending" || !await closeAisaAsyncJob(tx, jobId, BigInt(chargedMicros))) return { outcome: "already_closed" as const };
      const charge = billingEnabled() && chargedMicros > 0 ? await chargeJob(tx, job, chargedMicros) : undefined;
      if (job.anchorMessageId && jobId.startsWith("video_task_")) {
        // A missing channel secret must never prevent the charge. A database failure rolls back both writes.
        await keepVideoResult(tx, jobId, input.data, chargedMicros);
      }
      return { outcome: "settled" as const, job, charge };
    });
    if (result.outcome === "orphan") {
      // No submission was recorded here: a job from before this feature, or one whose submitting response was lost.
      logUnreconciledAisaJob("orphan_settled", { orgId, jobId, chargedMicros });
      return "orphan";
    }
    if (result.outcome === "foreign") {
      logUnreconciledAisaJob("foreign_job", { orgId, jobId, chargedMicros });
      return "foreign";
    }
    if (result.outcome === "already_closed") return "already_closed";

    const { job, charge } = result;
    const held = Number(job.heldMicros);
    const deduction = charge?.deduction;
    const short = deduction ? deduction.requested - (deduction.before - deduction.after) : BigInt(0);
    if (chargedMicros > held) {
      // The actual cost is charged in full. A cost well above the hold is worth a look at the upstream quote.
      if (chargedMicros > held * 1.2) logUnreconciledAisaJob("over_hold", { orgId, jobId, heldMicros: held, chargedMicros });
    }
    // The balance never goes below zero; what it could not cover is reported, not carried as debt.
    if (short > BigInt(0)) logUnreconciledAisaJob("balance_short", { orgId, jobId, heldMicros: held, chargedMicros, shortMicros: short });
    sendSpendNotification(orgId, charge?.notification, notify);
    const age = Date.now() - job.createdAt.getTime();
    captureProductEvent("waka_async_charge_settled", { orgId, source: "system", key: "aisa-job:" + jobId + ":" + job.createdAt.getTime() }, {
      observed_by: source, cost_band: band(chargedMicros),
      vs_hold: chargedMicros === held ? "equal" : chargedMicros < held ? "under" : "over",
      latency_band: age < 5 * 60_000 ? "under_5m" : age < 60 * 60_000 ? "under_1h" : age < 24 * 60 * 60_000 ? "under_24h" : "over_24h",
      balance_covered: short === BigInt(0),
    });
    return "settled";
  } catch {
    logUnreconciledAisaJob("settle_failed", { orgId, jobId, chargedMicros });
    return "failed";
  }
}

async function chargeJob(tx: Parameters<typeof writeChargeRow>[0], job: { jobId: string; organizationId: string; anchorMessageId: string | null }, costMicrosUsd: number) {
  const anchor = job.anchorMessageId
    ? await tx.query.message.findFirst({ where: { id: job.anchorMessageId, organizationId: job.organizationId }, columns: { id: true, chatId: true } })
    : undefined;
  // The submitting turn's anchor went with its chat: bill the team on an unattributed chat rather than skip the charge.
  const target = anchor
    ? { anchorId: anchor.id, chatId: anchor.chatId }
    : { anchorId: asyncChargeId(job.organizationId, job.jobId, "aisa-job-anchor"), chatId: (await ensureChat({ organizationId: job.organizationId, platform: "web", channelId: UNATTRIBUTED_CHARGE_CHANNEL, chatType: "p2p" }, tx)).id };
  return writeChargeRow(tx, { organizationId: job.organizationId, ...target, id: asyncChargeId(job.organizationId, job.jobId), costMicrosUsd, markup: readCreditMarkup() });
}

/** Report a job that closed without a final cost. Its hold is released; the charge needs manual reconciliation. */
export function reportExpiredAisaJob(job: { jobId: string; organizationId: string; heldMicros: bigint; hadReadCall: boolean }) {
  logUnreconciledAisaJob("expired", { orgId: job.organizationId, jobId: job.jobId, heldMicros: job.heldMicros });
  captureProductEvent("waka_async_charge_expired", { orgId: job.organizationId, source: "system", key: "aisa-job-expired:" + job.jobId }, {
    has_read_call: job.hadReadCall, hold_band: band(Number(job.heldMicros)),
  });
}
