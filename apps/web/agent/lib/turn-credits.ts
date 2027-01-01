import { waitUntil } from "@vercel/functions";
import { CHARGE_ROW_ID_PREFIX, UNATTRIBUTED_CHARGE_CHANNEL, aisaHoldPrefix, billingEnabled, transaction, db, deductCredits, type CreditDeduction, type Database, ensureChat, parseWebThreadId, markedUpMicros, readAvailableCredits, readCreditCommitments, readCreditMarkup, readCreditUsd, requireRow, tables, webThreadId } from "@waka/db";
import type { CreditUsageAlert } from "@waka/db/credits";
import { and, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { formatCredits } from "../../lib/credits";
import { logEvent } from "../../lib/event-log";
import { notifyCreditBalance } from "../../lib/api/billing-balance";
import { claimBalanceAlert } from "../../lib/billing/low-credit-notice";
import { configuredAutoTopUp } from "../../lib/billing/top-ups";
import { threadExists } from "../../lib/jobs";
import { reminderChatOf } from "./identity";
import { memberScope, type MemberAuth } from "./tool-support";

/** PostgreSQL 32-bit integer ceiling on Message.costMicrosUsd ($2,147.483647 per recorded charge row). */
export const MAX_CHARGE_MICROS = 2_147_483_647;
/** Organization balance ceiling ($0.50) below which turns serialize via a single org lease unless card auto-top-up is enabled. */
export const LOW_BALANCE_LEASE_THRESHOLD_MICROS = BigInt(500_000);
export const LOW_BALANCE_LEASE_KEY_PREFIX = "credit-turn-hold";
export const LOW_BALANCE_BUSY_MESSAGE =
  "Your team's credit balance is low and another request is already running. Please retry once it finishes or add credits.";
const DEFAULT_LOW_BALANCE_LEASE_TTL_MS = 10 * 60_000;
let lowBalanceLeaseTtlMsForTests: number | null = null;

/** Override the low-balance org turn lease TTL in unit tests. */
export function setLowBalanceLeaseTtlMsForTests(ms?: number) {
  lowBalanceLeaseTtlMsForTests = ms ?? null;
}

function creditTurnLeaseToken(sessionId: string, turnId: string): string {
  return createHash("sha256").update(JSON.stringify([sessionId, turnId])).digest("hex");
}

/** `balance` is what the team can still spend: its credits minus the holds of jobs that have not settled. */
export type LowBalanceLeaseResult =
  | { status: "acquired" | "not_needed" | "busy" | "exhausted"; balance: bigint; heldByJobs: boolean };

/**
 * When a team has a positive but low balance (<= $0.50) and no card auto-top-up configured,
 * serialize paid turns on a single org-scoped lease in `chat_state_locks` (10-minute TTL).
 * Re-calling for the same `(sessionId, turnId)` renews the lease atomically; another active turn gets `busy`.
 */
export async function acquireOrRenewLowBalanceLease(input: {
  orgId: string;
  sessionId: string;
  turnId: string;
}): Promise<LowBalanceLeaseResult> {
  const token = creditTurnLeaseToken(input.sessionId, input.turnId);
  const ttlMs = Math.max(1, Math.trunc(lowBalanceLeaseTtlMsForTests ?? DEFAULT_LOW_BALANCE_LEASE_TTL_MS));
  return transaction(async (tx) => {
    const credits = await readAvailableCredits(input.orgId, tx);
    const balance = credits.available;
    // Credits that exist but are all held by unsettled jobs block the turn without counting as an empty balance.
    const heldByJobs = balance <= BigInt(0) && credits.balance > BigInt(0);
    if (balance <= BigInt(0)) return { status: "exhausted" as const, balance, heldByJobs };
    if (balance > LOW_BALANCE_LEASE_THRESHOLD_MICROS) {
      return { status: "not_needed" as const, balance, heldByJobs };
    }
    const autoTopUp = await configuredAutoTopUp(input.orgId, tx);
    if (autoTopUp?.mode === "card") {
      return { status: "not_needed" as const, balance, heldByJobs };
    }
    const rows = await tx.execute<{ token: string }>(sql`
      INSERT INTO chat_state_locks (key_prefix, thread_id, token, expires_at, updated_at)
      VALUES (
        ${LOW_BALANCE_LEASE_KEY_PREFIX},
        ${input.orgId},
        ${token},
        now() + (${ttlMs} * interval '1 millisecond'),
        now()
      )
      ON CONFLICT (key_prefix, thread_id) DO UPDATE
      SET token = EXCLUDED.token,
          expires_at = EXCLUDED.expires_at,
          updated_at = now()
      WHERE chat_state_locks.token = EXCLUDED.token
         OR chat_state_locks.expires_at <= now()
      RETURNING token
    `, "objects");
    return rows.length > 0
      ? { status: "acquired" as const, balance, heldByJobs }
      : { status: "busy" as const, balance, heldByJobs };
  });
}

/** Release the low-balance org lease ONLY if still owned by `(sessionId, turnId)`. */
export async function releaseLowBalanceLease(input: {
  orgId: string;
  sessionId: string;
  turnId: string;
}): Promise<void> {
  const token = creditTurnLeaseToken(input.sessionId, input.turnId);
  await db
    .delete(tables.chatStateLocks)
    .where(
      and(
        eq(tables.chatStateLocks.keyPrefix, LOW_BALANCE_LEASE_KEY_PREFIX),
        eq(tables.chatStateLocks.threadId, input.orgId),
        eq(tables.chatStateLocks.token, token),
      ),
    );
}

/** True when another active turn currently holds this organization's low-balance concurrency lease. */
export async function hasCompetingLowBalanceLease(input: {
  orgId: string;
  sessionId?: string;
  turnId: string;
}): Promise<boolean> {
  const ownToken = input.sessionId ? creditTurnLeaseToken(input.sessionId, input.turnId) : null;
  const rows = await db.execute<{ token: string }>(sql`
    SELECT token
    FROM chat_state_locks
    WHERE key_prefix = ${LOW_BALANCE_LEASE_KEY_PREFIX}
      AND thread_id = ${input.orgId}
      AND expires_at > now()
    LIMIT 1
  `, "objects");
  const holder = rows[0]?.token;
  if (!holder) return false;
  return ownToken === null ? true : holder !== ownToken;
}

const AISA_CREDIT_HOLD_TTL_MS = 10 * 60_000;

/**
 * Reserve an AIsa batch's marked-up quote against the organization's balance before dispatch. Holds from other
 * in-flight batches count against the balance, so parallel sessions cannot each spend the same credits. A hold is
 * released after the call's charge is recorded, and expires on its own if that never happens.
 */
export function aisaCreditHoldId(sessionId: string, callId: string) {
  // Eve call IDs are unique within a session only.
  return createHash("sha256").update(JSON.stringify([sessionId, callId])).digest("hex");
}

export async function reserveAisaCredits(input: { orgId: string; holdId: string; micros: bigint }) {
  const keyPrefix = aisaHoldPrefix(input.orgId);
  return transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${keyPrefix}, 0))`);
    const { balance: total, jobs: jobHeld, calls: held } = await readCreditCommitments(input.orgId, tx, readCreditMarkup(), input.holdId);
    const balance = total > jobHeld ? total - jobHeld : BigInt(0);
    if (input.micros > balance - held) return { ok: false as const, balance, held, jobHeld };
    await tx.execute(sql`
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at, updated_at)
      VALUES (${keyPrefix}, ${input.holdId}, ${input.micros.toString()}, now() + (${AISA_CREDIT_HOLD_TTL_MS} * interval '1 millisecond'), now())
      ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, updated_at = now()
    `);
    return { ok: true as const, balance, held, jobHeld };
  });
}

/** Why paid work cannot start, with the numbers, so the model can say what is left and what is on hold. */
export function creditsShortMessage(needed: bigint, available: bigint, heldByJobs: bigint) {
  const credits = (micros: bigint, rounding?: "ceil") => formatCredits(micros, "en", readCreditUsd(), { grouping: false, rounding });
  // Rounded up, so it never reads as the same number the team can use.
  const short = `The team does not have enough credits for this AIsa quote: it needs ${credits(needed, "ceil")} and the team can use ${credits(available)} now.`;
  return heldByJobs > BigInt(0)
    ? `${short} Another ${credits(heldByJobs)} are on hold for jobs still running, such as a video, or for scheduled posts. Retry once they finish or add credits.`
    : short;
}

/** Why `reserveAisaCredits` refused, as the reason to record and the message for the model. */
export function creditHoldRefusal(needed: bigint, hold: { balance: bigint; held: bigint; jobHeld: bigint }) {
  return hold.held > BigInt(0)
    ? { reason: "low_balance_busy" as const, message: "The team's remaining credits are reserved by other AIsa calls still running. Retry once they finish or add credits." }
    : { reason: hold.jobHeld > BigInt(0) ? "held_by_pending_jobs" as const : "quote_exceeds_balance" as const, message: creditsShortMessage(needed, hold.balance, hold.jobHeld) };
}

/** Shrink an existing quote without adding time or recreating a settled reservation. */
export async function reduceAisaHold(tx: Database, orgId: string, holdId: string, remaining: bigint) {
  const prefix = aisaHoldPrefix(orgId);
  if (remaining <= BigInt(0)) {
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${prefix} AND cache_key = ${holdId}`);
  } else {
    await tx.execute(sql`
      UPDATE chat_state_cache SET value = ${remaining.toString()}
      WHERE key_prefix = ${prefix} AND cache_key = ${holdId} AND value::numeric > ${remaining.toString()}::numeric
    `);
  }
}

export function releaseAisaCredits(input: { orgId: string; holdId: string }) {
  return reduceAisaHold(db, input.orgId, input.holdId, BigInt(0));
}

export function costMicros(value: unknown, multiplier = 1): number {
  if (typeof value !== "number") return 0;
  const micros = Math.round(value * multiplier);
  // Message.costMicrosUsd is a PostgreSQL integer.
  if (!Number.isSafeInteger(micros) || micros < 0 || micros > MAX_CHARGE_MICROS) {
    console.warn("Skipping invalid Eve charge");
    return 0;
  }
  return micros;
}

/**
 * Split a non-negative charge into chunks that fit Message.costMicrosUsd (PostgreSQL 32-bit integer)
 * so an exceptionally large tool charge is never silently dropped.
 */
export function splitChargeMicros(value: unknown, multiplier = 1): number[] {
  if (typeof value !== "number") return [];
  const micros = Math.round(value * multiplier);
  if (!Number.isSafeInteger(micros) || micros <= 0) {
    if (micros !== 0) console.warn("Skipping invalid Eve charge");
    return [];
  }
  const chunks: number[] = [];
  let remaining = micros;
  while (remaining > 0) {
    const part = Math.min(remaining, MAX_CHARGE_MICROS);
    chunks.push(part);
    remaining -= part;
  }
  return chunks;
}

export function spendNotification({ before, after }: Pick<CreditDeduction, "before" | "after">, threshold: bigint | null, alert?: CreditUsageAlert) {
  const crossedThreshold = threshold !== null && before > threshold && after <= threshold;
  if (crossedThreshold || alert) return { alertOnly: !crossedThreshold, alert };
}

type ChargeNotification = ReturnType<typeof spendNotification>;

/**
 * Write one charge row under its content-free anchor and deduct its marked-up cost, all in the caller's
 * transaction. Returns nothing when the row already exists, so a repeated charge is never deducted twice.
 * Throws on failure: the caller's transaction must roll back with it.
 */
export async function writeChargeRow(tx: Database, input: {
  organizationId: string;
  anchorId: string;
  chatId: string;
  userId?: string | null;
  id: string;
  costMicrosUsd: number;
  markup: string;
  /** The model a model charge paid for, with its tokens. Absent for paid data. */
  model?: { id: string; inputTokens: number; cachedInputTokens: number; outputTokens: number };
  /** The cost of a check that ran before any turn. Usage counts the spend, but no run. */
  noTurn?: boolean;
}): Promise<{ deduction: CreditDeduction; notification?: ChargeNotification } | undefined> {
  const { organizationId, anchorId, id, costMicrosUsd, model } = input;
  const anchor = await ensureChargeAnchor(tx, input);
  const inserted = await tx.insert(tables.message).values({
    id, turnId: anchorId, organizationId, chatId: anchor.chatId, role: "assistant", status: "done",
    parts: [], costMicrosUsd, finishedAt: new Date(), ...(input.noTurn && { error: "no_turn" }),
    ...(model && {
      model: model.id, inputTokens: model.inputTokens, cachedInputTokens: model.cachedInputTokens, outputTokens: model.outputTokens,
    }),
  }).onConflictDoNothing().then(({ rowCount }) => ({ count: rowCount ?? 0 }));
  if (inserted.count !== 1) return;
  const deduction = await deductCredits(tx, organizationId, markedUpMicros(costMicrosUsd, input.markup), costMicrosUsd);
  if (!billingEnabled() || deduction.before === deduction.after) return { deduction };
  const [settings, alert] = await Promise.all([
    configuredAutoTopUp(organizationId, tx),
    deduction.after > BigInt(0) ? claimBalanceAlert(tx, organizationId, deduction) : { level: 100 as const, remainingMicros: deduction.after.toString() },
  ]);
  return { deduction, notification: spendNotification(deduction, settings?.thresholdMicros ?? null, alert) };
}

/** Create the content-free anchor that charge rows join, unless it exists, and return the chat it lives in. */
export async function ensureChargeAnchor(tx: Database, input: { organizationId: string; anchorId: string; chatId: string; userId?: string | null }) {
  const { organizationId, anchorId } = input;
  // The message foreign key and shape check require an anchor for assistant charge rows.
  await tx
    .insert(tables.message)
    .values({
      id: anchorId,
      turnId: anchorId,
      organizationId,
      chatId: input.chatId,
      role: "user",
      parts: [],
      // The acting account may have been deleted mid-turn; the charge must still land.
      createdByUserId: input.userId ? sql`(SELECT id FROM "user" WHERE id = ${input.userId})` : null,
    })
    .onConflictDoNothing();
  return tx.query.message.findFirst({ where: { id: anchorId, organizationId }, columns: { chatId: true } }).then(requireRow);
}

export function sendSpendNotification(organizationId: string, notification: ChargeNotification, notify = notifyCreditBalance) {
  if (!notification) return;
  const sent = notify({ organizationId, ...notification }).catch(() => {
    console.error("[billing] Balance notification failed", organizationId);
  });
  if (process.env.VERCEL) waitUntil(sent);
}

/** The ID of the anchor that a turn's charges join. Null without a member. */
export function chargeAnchorId(auth: MemberAuth, sessionId: string, turnId: string) {
  const scope = memberScope(auth);
  // For a scheduled run, link it to the occurrence's trigger without changing the deduplication key.
  const trigger = auth.current?.attributes.scheduledTurnId;
  return scope && (typeof trigger === "string" ? CHARGE_ROW_ID_PREFIX + trigger : turnChargeKey(scope.orgId, sessionId, turnId));
}

/** The id of a turn's charge anchor and the chat its charges belong to. */
export async function turnChargeAnchor(auth: MemberAuth, sessionId: string, turnId: string) {
  const scope = memberScope(auth);
  if (!scope) return null;
  // Keep a separate content-free anchor so account deletion can retain the charge.
  const anchorId = chargeAnchorId(auth, sessionId, turnId)!;
  const existing = await db.query.message.findFirst({ where: { id: anchorId }, columns: { chatId: true } }).then((row) => row ?? null);
  const chatId = existing?.chatId ?? await chargeChatId(auth, scope);
  return { scope, anchorId, chatId };
}

/** Marks the charges of a turn that Waka chose not to answer, so credit alerts do not count it as a request it handled. */
export async function markSilentTurn(auth: MemberAuth, sessionId: string, turnId: string) {
  const turn = await turnChargeAnchor(auth, sessionId, turnId);
  if (turn) await db.update(tables.message).set({ error: "no_reply" }).where(and(eq(tables.message.turnId, turn.anchorId), eq(tables.message.role, "assistant")));
}

export function turnChargeKey(orgId: string, sessionId: string, turnId: string, ...parts: string[]) {
  return CHARGE_ROW_ID_PREFIX + createHash("sha256").update(JSON.stringify([orgId, sessionId, turnId, ...parts])).digest("hex");
}

export async function recordTurnCharge(input: {
  auth: MemberAuth;
  sessionId: string;
  turnId: string;
  chargeId: string;
  costMicrosUsd: number;
  markup?: string;
  /** The model a model charge paid for, with its tokens. Absent for paid data. */
  model?: { id: string; inputTokens: number; cachedInputTokens: number; outputTokens: number };
  settleHold?: { holdId: string; remaining: bigint };
  noTurn?: boolean;
}, notify = notifyCreditBalance) {
  const { auth, sessionId, turnId, chargeId, costMicrosUsd, model, noTurn } = input;
  let orgId: string | undefined;
  try {
    const scope = memberScope(auth);
    if (!scope || costMicrosUsd === 0) return;
    orgId = scope.orgId;

    const turn = await turnChargeAnchor(auth, sessionId, turnId);
    const { anchorId, chatId } = requireRow(turn ?? undefined);
    const id = turnChargeKey(scope.orgId, sessionId, turnId, chargeId);
    const markup = input.markup ?? readCreditMarkup();
    if (!chatId) {
      logEvent("billing.failed", { org_id: scope.orgId, reason: "credit_charge_failed" }, "ERROR");
      console.warn("Skipping Eve charge without a chat", { sessionId, turnId, chargeId });
      return;
    }

    const result = await transaction(async tx => {
      const charge = await writeChargeRow(tx, {
        organizationId: scope.orgId, anchorId, chatId, userId: scope.userId, id, costMicrosUsd, markup, model, noTurn,
      });
      if (input.settleHold) await reduceAisaHold(tx, scope.orgId, input.settleHold.holdId, input.settleHold.remaining);
      return charge;
    });
    sendSpendNotification(scope.orgId, result?.notification, notify);
    return result?.deduction;
  } catch (error) {
    logEvent("billing.failed", { org_id: orgId, reason: "credit_charge_failed" }, "ERROR");
    console.warn("Could not record Eve charge", { sessionId, turnId, chargeId, error: error instanceof Error ? error.name : typeof error });
  }
}

/**
 * Record an AIsa tool call's confirmed billed cost once, idempotently keyed by `callId`.
 * Shared between `call.settled` and post-abort settlement inside `aisa_run` so an aborted call
 * that still received upstream billing never escapes metering or double-bills.
 */
export async function recordAisaCallCharge(input: {
  auth: MemberAuth;
  sessionId: string;
  turnId: string;
  callId: string;
  billedMicros: unknown;
  /** The unconfirmed share of this batch, before markup. */
  pendingMicros?: number;
  markup?: string;
}, notify = notifyCreditBalance): Promise<{ exhausted: boolean }> {
  const chunks = splitChargeMicros(input.billedMicros);
  const holdId = aisaCreditHoldId(input.sessionId, input.callId);
  const remaining = markedUpMicros(input.pendingMicros ?? 0, input.markup);
  if (input.billedMicros === 0) {
    const scope = memberScope(input.auth);
    if (scope) await reduceAisaHold(db, scope.orgId, holdId, remaining);
  }
  let exhausted = false;
  for (const [index, costMicrosUsd] of chunks.entries()) {
    const charge = await recordTurnCharge({
      auth: input.auth,
      sessionId: input.sessionId,
      turnId: input.turnId,
      chargeId: index === 0 ? "aisa:" + input.callId : "aisa:" + input.callId + ":" + index,
      costMicrosUsd,
      markup: input.markup,
      settleHold: index === chunks.length - 1 ? { holdId, remaining } : undefined,
    }, notify);
    if (charge && charge.after <= BigInt(0)) exhausted = true;
  }
  return { exhausted };
}

async function chargeChatId(auth: MemberAuth, scope: NonNullable<ReturnType<typeof memberScope>>) {
  const attrs = auth.current?.attributes;
  if (typeof attrs?.scheduledSegmentId === "string") {
    const segment = await db.query.message
      .findFirst({
        where: { id: attrs.scheduledSegmentId, organizationId: scope.orgId, role: "assistant" },
        columns: { chatId: true },
      })
      .then((row) => row ?? null);
    if (segment) return segment.chatId;
  } else if (scope.memberId && scope.userId && await db.query.user.findFirst({ where: { id: scope.userId }, columns: { id: true } })) {
    // A colleague's interactive charge belongs to their own web chat, outside the goal cap.
    const destination = auth.current?.authenticator === "waka-web" && attrs?.webAudience
      ? { platform: "web" as const, channelId: attrs.webParticipant ? webThreadId(scope.memberId) : String(attrs.webThreadId), chatType: "p2p" as const }
      : reminderChatOf(auth.current);
    // Only the web channel may register a discussion. A late charge must never recreate a deleted one.
    if (destination?.platform === "web" && parseWebThreadId(destination.channelId)?.taskId) {
      const chat = await db.query.chat.findFirst({ where: { organizationId: scope.orgId, platform: "web",
        channelId: destination.channelId, threadRootId: scope.memberId }, columns: { id: true } });
      if (chat) return chat.id;
    } else if (destination && await threadExists(destination.channelId)) return (await ensureChat({ ...destination, organizationId: scope.orgId, threadRootId: scope.memberId })).id;
  }
  // Never skip a charge because its conversation is gone: bill the organization on an unattributed chat.
  return (await ensureChat({ organizationId: scope.orgId, platform: "web", channelId: UNATTRIBUTED_CHARGE_CHANNEL, chatType: "p2p" })).id;
}
