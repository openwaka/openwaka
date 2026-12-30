import {
  billingEnabled,
  CHARGE_ROW_ID_PREFIX,
  db,
  readCreditMarkup,
  readCreditUsd,
  readParts,
  runOf,
  summarizeTurn,
  tables,
  TASK_SUMMARY_FAIL_PREFIX,
  TASK_SUMMARY_KEEP_PREFIX,
  TASK_SUMMARY_LEFT_NOTICE_PREFIX,
  TASK_SUMMARY_OPT_OUT_PREFIX,
  TASK_SUMMARY_STATE_PREFIX,
} from "@waka/db";
import { parseLocalDateTime, runsMoreThanWeekly, wallClock, wallToInstant, type Schedule } from "@waka/db/reminder-schedule";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { createHash } from "node:crypto";

import { captureProductEvent } from "./analytics/product-server";
import { HIGH_SPEND_CREDITS } from "./task-summary-limits";
import { wholeCredits } from "./credits";

const cache = tables.chatStateCache;
const target = [cache.keyPrefix, cache.cacheKey];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SUMMARY_INTERVAL_DAYS = 7;
export const SUMMARY_INTERVAL_MS = SUMMARY_INTERVAL_DAYS * DAY;
const SUMMARY_KEEP_DAYS = 90;
const SUMMARY_KEEP_MS = SUMMARY_KEEP_DAYS * DAY;
/** Consecutive deterministic failures required before auto-pause warning / auto-pause applies. */
export const DETERMINISTIC_FAIL_STREAK = 5;
/** Confirmed delivered summary notices required before deterministic-failure auto-pause. */
const AUTO_PAUSE_NOTICE_COUNT = 2;
/** Minimum elapsed days since the first delivered failure notice before auto-pausing. */
const AUTO_PAUSE_WAIT_DAYS = 14;
const AUTO_PAUSE_WAIT_MS = AUTO_PAUSE_WAIT_DAYS * DAY;

export function highWeeklySpend(micros: bigint): boolean {
  return wholeCredits(micros, readCreditUsd()) >= HIGH_SPEND_CREDITS;
}
/** Earliest local hour (09:00) for sending weekly summaries so creators are not woken overnight. */
const SUMMARY_MIN_LOCAL_HOUR = 9;

/**
 * Explicit allowlist of task/target-invalidating failure reasons that can count toward deterministic-failure warnings
 * and auto-pause. Explicitly excludes `credits_exhausted`, `low_balance_busy`, `slack_unavailable`, transient send
 * errors, model errors, and unknown platform failures.
 */
const DETERMINISTIC_FAILURE_CODES = new Set([
  "channel_not_connected",
  "slack_installation_changed",
  "slack_channel_unavailable",
  "slack_thread_unavailable",
  "telegram_not_linked",
  "imessage_not_linked",
  "whatsapp_not_linked",
  "web_member_unavailable",
]);

const PERMANENT_SLACK_SEND_ERROR = /\b(is_archived|channel_not_found|not_in_channel|thread_deleted|account_inactive|token_revoked)\b/;

export function isDeterministicFailure(reason: string | null | undefined): boolean {
  if (!reason) return false;
  if (DETERMINISTIC_FAILURE_CODES.has(reason)) return true;
  if (reason.startsWith("slack_send_failed ") && PERMANENT_SLACK_SEND_ERROR.test(reason)) return true;
  return false;
}

/** Deterministic ISO weekday (1 = Monday .. 5 = Friday) for first-week rollout staggering. */
export function staggerWeekday(organizationId: string, userId: string): number {
  const hash = createHash("sha256").update(`${organizationId}:${userId}`).digest();
  return (hash.readUInt32BE(0) % 5) + 1;
}

/** Concrete weekly schedule suggestion for a task that currently runs more than once a week. */
export function weeklySuggestionFor(schedule: Schedule, timeZone: string): { weekday: number; minuteOfDay: number } | null {
  if (!runsMoreThanWeekly(schedule)) return null;
  if (schedule.kind === "weekly") {
    const weekday = schedule.weekdays.includes(1) ? 1 : Math.min(...schedule.weekdays);
    return { weekday, minuteOfDay: schedule.minuteOfDay };
  }
  if (schedule.kind === "interval") {
    const parsed = parseLocalDateTime(schedule.start);
    if (!parsed) return { weekday: 1, minuteOfDay: 9 * 60 };
    const instant = wallToInstant(parsed, timeZone);
    const wall = wallClock(instant, timeZone);
    return { weekday: wall.weekday, minuteOfDay: parsed.hour * 60 + parsed.minute };
  }
  return null;
}

export async function isSummaryOptedOut(userId: string): Promise<boolean> {
  const row = await db.query.chatStateCache.findFirst({
    where: { keyPrefix: TASK_SUMMARY_OPT_OUT_PREFIX, cacheKey: userId },
    columns: { cacheKey: true },
  });
  return Boolean(row);
}

export async function setSummaryOptOut(userId: string, optedOut: boolean, source: "web" | "agent" = "web"): Promise<void> {
  await saveSummaryPreference(userId, optedOut);
  captureProductEvent("waka_preference_changed", { userId, source }, {
    scope: "account", setting_class: "taskSummaries", action: optedOut ? "remove" : "set",
  });
}

async function saveSummaryPreference(userId: string, optedOut: boolean) {
  if (optedOut) {
    const now = new Date();
    await db.insert(cache).values({
      keyPrefix: TASK_SUMMARY_OPT_OUT_PREFIX,
      cacheKey: userId,
      value: now.toISOString(),
      expiresAt: null,
      updatedAt: now,
    }).onConflictDoUpdate({
      target,
      set: { value: now.toISOString(), expiresAt: null, updatedAt: now },
    });
    return;
  }
  await db.delete(cache).where(and(eq(cache.keyPrefix, TASK_SUMMARY_OPT_OUT_PREFIX), eq(cache.cacheKey, userId)));
}

/**
 * Time-windowed marked-up spend per reminderId in `[from, to)` (micro-USD).
 * Mirrors `billing-usage.ts` attribution without reusing unwindowed `goalSpends`.
 */
export async function readReminderWindowSpends(
  organizationId: string,
  reminderIds: readonly string[],
  from: Date,
  to: Date,
): Promise<Map<string, bigint>> {
  const result = new Map<string, bigint>();
  if (!reminderIds.length || !billingEnabled()) return result;
  const rows = await db.execute<{ reminderId: string; totalMicros: string }>(sql`
    SELECT COALESCE(direct."reminderId", run."reminderId") AS "reminderId",
           COALESCE(SUM(ROUND(m."costMicrosUsd" * ${readCreditMarkup()}::numeric)), 0)::text AS "totalMicros"
    FROM message m
    JOIN message anchor ON anchor.id = m."turnId" AND anchor."organizationId" = m."organizationId"
    LEFT JOIN reminder_occurrence direct ON direct."messageId" = m.id
    LEFT JOIN reminder_occurrence run ON run."messageId" = CASE
      WHEN starts_with(anchor.id, ${CHARGE_ROW_ID_PREFIX}) THEN substr(anchor.id, ${CHARGE_ROW_ID_PREFIX.length + 1})
      ELSE anchor.id END
    WHERE m."organizationId" = ${organizationId}
      AND m.role = 'assistant'
      AND m."costMicrosUsd" IS NOT NULL
      AND m."createdAt" >= ${from.toISOString()} AND m."createdAt" < ${to.toISOString()}
      AND COALESCE(direct."reminderId", run."reminderId") IN (${sql.join(reminderIds.map(id => sql`${id}`), sql`, `)})
    GROUP BY 1
  `, "objects");
  for (const row of rows) result.set(row.reminderId, BigInt(row.totalMicros));
  return result;
}

export type ReminderWindowStats = {
  windowRuns: number;
  deliveredRuns: number;
  completedRuns: number;
  failedRuns: number;
  deterministicFailStreak: number;
  latestFailureReason: string | null;
  latestNonFailedAt: Date | null;
  latestManualRunAt: Date | null;
};

/**
 * Compute 7-day run outcomes and consecutive deterministic failure streaks for a creator's reminders.
 * Reads recent schedule occurrences per reminder without touching message transcripts or calling any model.
 */
export async function readReminderWindowStats(
  reminderIds: readonly string[],
  from: Date,
  to: Date,
): Promise<Map<string, ReminderWindowStats>> {
  const result = new Map<string, ReminderWindowStats>();
  if (!reminderIds.length) return result;
  for (const id of reminderIds) {
    result.set(id, {
      windowRuns: 0,
      deliveredRuns: 0,
      completedRuns: 0,
      failedRuns: 0,
      deterministicFailStreak: 0,
      latestFailureReason: null,
      latestNonFailedAt: null,
      latestManualRunAt: null,
    });
  }

  // A global row limit lets a frequent job crowd out quieter jobs. Page each
  // schedule back through the full window, plus enough history to prove a streak.
  for (const reminderId of reminderIds) {
    const stat = result.get(reminderId)!;
    const manual = await db.query.reminderOccurrence.findFirst({
      where: { reminderId, trigger: "manual", createdAt: { lt: to } },
      columns: { createdAt: true }, orderBy: { createdAt: "desc" },
    });
    stat.latestManualRunAt = manual?.createdAt ?? null;
    let before = to;
    let streakOpen = true;
    const pageSize = 64;
    while (true) {
      const list = await db.query.reminderOccurrence.findMany({
        where: {
          reminderId, scheduledAt: { lt: before },
          trigger: "schedule",
          status: { in: ["executed", "failed"] },
        },
        columns: { id: true, reminderId: true, status: true, error: true, scheduledAt: true, executedAt: true },
        orderBy: { scheduledAt: "desc" },
        limit: pageSize,
        with: {
          message: {
            columns: { id: true },
            with: {
              turnRows: {
                columns: { role: true, status: true, error: true, parts: true },
                orderBy: { seq: "asc" },
              },
            },
          },
        },
      });
      for (const { message, ...occ } of list) {
        const rows = (message?.turnRows ?? []).map(row => ({ ...row, parts: readParts(row.parts) }));
        const { status, reason } = runOf(occ, rows.length ? summarizeTurn(rows) : null);
        if (status === "running" || status === "pending" || status === "awaiting_continuation" || status === "unknown" || status === "missed" || status === "skipped") {
          streakOpen = false;
          stat.latestNonFailedAt ??= occ.scheduledAt;
          continue;
        }
        const inWindow = occ.scheduledAt >= from && occ.scheduledAt < to;
        if (inWindow) {
          stat.windowRuns += 1;
          if (status === "delivered" || status === "awaiting_reply") stat.deliveredRuns += 1;
          else if (status === "completed") stat.completedRuns += 1;
          else if (status === "failed") stat.failedRuns += 1;
        }
        const at = occ.executedAt ?? occ.scheduledAt;
        if (status === "failed") {
          if (streakOpen) {
            if (isDeterministicFailure(reason)) {
              stat.deterministicFailStreak += 1;
              stat.latestFailureReason ??= reason;
            } else {
              stat.latestNonFailedAt ??= at;
              streakOpen = false;
            }
          }
          if (inWindow && !stat.latestFailureReason && reason) {
            stat.latestFailureReason = reason;
          }
        } else {
          if (!stat.latestNonFailedAt || at > stat.latestNonFailedAt) stat.latestNonFailedAt = at;
          streakOpen = false;
        }
      }
      if (list.length < pageSize) break;
      before = list.at(-1)!.scheduledAt;
      if (before <= from && (!streakOpen || stat.deterministicFailStreak >= DETERMINISTIC_FAIL_STREAK)) break;
    }
  }
  return result;
}

type SummaryCheckState = { lastCheckedAt: string; lastSentAt?: string };

const stateKey = (organizationId: string, userId: string) => `${organizationId}:${userId}`;

/**
 * Atomically claim the creator's 7-day summary check slot.
 * On first rollout (no prior record), staggers checks across Monday–Friday by user hash and waits until 09:00 local time.
 */
export async function claimSummaryCheckSlot(
  organizationId: string,
  userId: string,
  timeZone: string,
  now: Date,
  options: { force?: boolean } = {},
): Promise<boolean> {
  const wall = wallClock(now, timeZone);
  if (!options.force && wall.hour < SUMMARY_MIN_LOCAL_HOUR) return false;
  const key = stateKey(organizationId, userId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"waka:task-summary:" + key}, 0))`);
    const existing = await tx.query.chatStateCache.findFirst({
      where: { keyPrefix: TASK_SUMMARY_STATE_PREFIX, cacheKey: key },
      columns: { value: true },
    });
    let prev: SummaryCheckState | null = null;
    if (existing) {
      try { prev = JSON.parse(existing.value) as SummaryCheckState; } catch { prev = null; }
    }
    if (prev?.lastCheckedAt === now.toISOString()) return false;
    if (!options.force) {
      if (prev?.lastCheckedAt) {
        if (now.getTime() - Date.parse(prev.lastCheckedAt) < SUMMARY_INTERVAL_MS) return false;
      } else if (wall.weekday !== staggerWeekday(organizationId, userId)) {
        return false;
      }
    }
    const next: SummaryCheckState = { ...prev, lastCheckedAt: now.toISOString() };
    await tx.insert(cache).values({
      keyPrefix: TASK_SUMMARY_STATE_PREFIX,
      cacheKey: key,
      value: JSON.stringify(next),
      expiresAt: null,
      updatedAt: now,
    }).onConflictDoUpdate({
      target,
      set: { value: JSON.stringify(next), expiresAt: null, updatedAt: now },
    });
    return true;
  });
}

export async function recordSummarySent(organizationId: string, userId: string, now: Date): Promise<void> {
  const key = stateKey(organizationId, userId);
  const existing = await db.query.chatStateCache.findFirst({
    where: { keyPrefix: TASK_SUMMARY_STATE_PREFIX, cacheKey: key },
    columns: { value: true },
  });
  let prev: SummaryCheckState = { lastCheckedAt: now.toISOString() };
  if (existing) {
    try { prev = JSON.parse(existing.value) as SummaryCheckState; } catch { /* ignore */ }
  }
  const next: SummaryCheckState = { ...prev, lastSentAt: now.toISOString() };
  await db.insert(cache).values({
    keyPrefix: TASK_SUMMARY_STATE_PREFIX,
    cacheKey: key,
    value: JSON.stringify(next),
    expiresAt: null,
    updatedAt: now,
  }).onConflictDoUpdate({
    target,
    set: { value: JSON.stringify(next), expiresAt: null, updatedAt: now },
  });
}

export type FailureNoticeState = {
  notices: string[];
  firstNoticedAt: string;
  lastNoticedAt: string;
};

export async function readFailureNoticeState(reminderId: string, now = new Date()): Promise<FailureNoticeState | null> {
  const row = await db.query.chatStateCache.findFirst({
    where: { keyPrefix: TASK_SUMMARY_FAIL_PREFIX, cacheKey: reminderId },
    columns: { value: true, expiresAt: true },
  });
  if (!row || (row.expiresAt && row.expiresAt <= now)) return null;
  try {
    const parsed = JSON.parse(row.value) as FailureNoticeState;
    if (Array.isArray(parsed.notices) && typeof parsed.firstNoticedAt === "string") return parsed;
  } catch { /* ignore */ }
  return null;
}

/** Record one confirmed delivered summary notice warning about deterministic failures. */
export async function recordFailureNoticeDelivered(reminderId: string, now: Date): Promise<void> {
  const prev = await readFailureNoticeState(reminderId, now);
  const iso = now.toISOString();
  const next: FailureNoticeState = prev
    ? { notices: [...prev.notices.slice(-4), iso], firstNoticedAt: prev.firstNoticedAt, lastNoticedAt: iso }
    : { notices: [iso], firstNoticedAt: iso, lastNoticedAt: iso };
  const expiresAt = new Date(now.getTime() + SUMMARY_KEEP_MS);
  await db.insert(cache).values({
    keyPrefix: TASK_SUMMARY_FAIL_PREFIX,
    cacheKey: reminderId,
    value: JSON.stringify(next),
    expiresAt,
    updatedAt: now,
  }).onConflictDoUpdate({
    target,
    set: { value: JSON.stringify(next), expiresAt, updatedAt: now },
  });
}

export async function clearFailureNoticeState(reminderId: string): Promise<void> {
  await db.delete(cache).where(and(eq(cache.keyPrefix, TASK_SUMMARY_FAIL_PREFIX), eq(cache.cacheKey, reminderId)));
}

/** Whether a failing task meets the strict deterministic auto-pause criteria. */
export function shouldAutoPauseFailing(
  reminder: { updatedAt: Date },
  stats: ReminderWindowStats,
  failState: FailureNoticeState | null,
  now: Date,
): boolean {
  if (stats.deterministicFailStreak < DETERMINISTIC_FAIL_STREAK) return false;
  if (!failState || failState.notices.length < AUTO_PAUSE_NOTICE_COUNT) return false;
  const firstAt = Date.parse(failState.firstNoticedAt);
  if (Number.isNaN(firstAt) || now.getTime() - firstAt < AUTO_PAUSE_WAIT_MS) return false;
  return !failureInterrupted(reminder, stats, failState);
}

export function failureInterrupted(
  reminder: { updatedAt: Date }, stats: ReminderWindowStats, failState: FailureNoticeState,
): boolean {
  const firstAt = Date.parse(failState.firstNoticedAt);
  if (reminder.updatedAt.getTime() > firstAt) return true;
  if (stats.latestNonFailedAt && stats.latestNonFailedAt.getTime() > firstAt) return true;
  return Boolean(stats.latestManualRunAt && stats.latestManualRunAt.getTime() > firstAt);
}

export async function isKeepSnoozed(reminderId: string, now: Date): Promise<boolean> {
  const row = await db.query.chatStateCache.findFirst({
    where: { keyPrefix: TASK_SUMMARY_KEEP_PREFIX, cacheKey: reminderId },
    columns: { expiresAt: true },
  });
  return Boolean(row?.expiresAt && row.expiresAt > now);
}

/** Record a 90-day "Keep" snooze for a task from a periodic summary. */
export async function recordKeepSnooze(reminderId: string, now: Date): Promise<void> {
  const expiresAt = new Date(now.getTime() + SUMMARY_KEEP_MS);
  await db.insert(cache).values({
    keyPrefix: TASK_SUMMARY_KEEP_PREFIX,
    cacheKey: reminderId,
    value: now.toISOString(),
    expiresAt,
    updatedAt: now,
  }).onConflictDoUpdate({
    target,
    set: { value: now.toISOString(), expiresAt, updatedAt: now },
  });
}

export async function clearKeepSnooze(reminderId: string): Promise<void> {
  await db.delete(cache).where(and(eq(cache.keyPrefix, TASK_SUMMARY_KEEP_PREFIX), eq(cache.cacheKey, reminderId)));
}

/** Clean up expired summary cache rows and rows whose reminders are no longer active/paused. */
export async function pruneTaskSummaries(now = new Date()): Promise<void> {
  await db.delete(cache).where(and(
    inArray(cache.keyPrefix, [TASK_SUMMARY_FAIL_PREFIX, TASK_SUMMARY_KEEP_PREFIX, TASK_SUMMARY_LEFT_NOTICE_PREFIX]),
    lt(cache.expiresAt, now),
  ));
  await db.execute(sql`
    DELETE FROM chat_state_cache WHERE key_prefix IN (${TASK_SUMMARY_FAIL_PREFIX}, ${TASK_SUMMARY_KEEP_PREFIX})
      AND NOT EXISTS (SELECT 1 FROM reminder r WHERE r.id = cache_key AND r.status IN ('active', 'paused'))
  `);
}
