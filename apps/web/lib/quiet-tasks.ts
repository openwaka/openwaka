import {
  billingEnabled, CHARGE_ROW_ID_PREFIX, db, DOC_OPENED_PREFIX, DOC_REQUEST_PREFIX, DOC_REQUEST_SENT_PREFIX, isToolPart, localNow, POST_MESSAGE_TOOL, QUIET_TASK_PREFIX, readParts, replyTextOf,
  runOf, scheduledTriggerOf, scheduleFromColumns, summarizeTurn, tables, toolNameOf, type RunStatus,
} from "@waka/db";
import { runsMoreThanWeekly, type WeeklyPace } from "@waka/db/reminder-schedule";
import { and, eq, inArray, isNull, like, lt, or, sql } from "drizzle-orm";

import { personPostedSince } from "../agent/lib/slack-thread-cache";
import { captureProductEvent } from "./analytics/product-server";

/**
 * Recurring tasks whose results nobody reacts to. Waka asks the creator once whether a task is still needed. Without an
 * answer or a sign of a reader, it runs once a week from a week later on, until there is one.
 *
 * One `chat_state_cache` row holds the question: `value` is when it was asked, and without an expiry it is open. An
 * expiry means that it was answered or never arrived, and keeps the task from being asked about again until then.
 */
const cache = tables.chatStateCache;
const target = [cache.keyPrefix, cache.cacheKey];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const ASK_AGAIN = 90 * DAY;
/** Delivered runs in a row without a sign of a reader before Waka asks. */
const UNREAD_RUNS = 5;

type Reminder = typeof tables.reminder.$inferSelect;
type Chat = Pick<typeof tables.chat.$inferSelect, "id" | "platform" | "chatType" | "channelId">;
export type QuietSign = "reply" | "emoji" | "doc" | "run_now" | "edit";
type Run = { slot: Date; status: RunStatus; usedTool: boolean; /** The app's ID of the sent message. */ sentId: string; text: string };
export type QuietTask = {
  reminder: Reminder;
  chat: Chat;
  member: { memberId: string; userId: string };
  /** The latest scheduled runs that did not fail, newest first. */
  runs: Run[];
  /** Since when nobody reacted. */
  since: Date;
  /** Null while the task was not asked about. */
  askedAt: Date | null;
  /** What shows that somebody reads the results after all. */
  sign: QuietSign | null;
};

const question = (id: string) => and(eq(cache.keyPrefix, QUIET_TASK_PREFIX), eq(cache.cacheKey, id));
export const weeklyFrom = (askedAt: Date) => new Date(askedAt.getTime() + WEEK);

/** The pace of a task that is asked about, for `weeklySlot`. */
export const quietPace = ({ askedAt, runs }: QuietTask & { askedAt: Date }): WeeklyPace => ({ from: weeklyFrom(askedAt), lastRunAt: runs[0]?.slot ?? null });

/** Where Waka keeps whether a person wrote. Elsewhere silence would mean nothing. A WhatsApp chat that was silent for a day accepts no question. */
function keepsReplies({ platform, chatType }: Chat) {
  return platform === "slack" || (platform !== "whatsapp" && chatType === "p2p" && billingEnabled());
}

async function recentRuns(reminderId: string, limit: number): Promise<Run[]> {
  const occurrences = await db.query.reminderOccurrence.findMany({
    where: { reminderId, trigger: "schedule", status: { in: ["pending", "executed", "failed"] } },
    columns: { status: true, error: true, scheduledAt: true }, orderBy: { scheduledAt: "desc" }, limit,
    with: { message: { columns: { id: true }, with: { turnRows: { columns: { role: true, status: true, error: true, parts: true }, orderBy: { seq: "asc" } } } } },
  });
  return occurrences.flatMap(({ message, ...occurrence }) => {
    const rows = (message?.turnRows ?? []).map(row => ({ ...row, parts: readParts(row.parts) }));
    const { status } = runOf(occurrence, rows.length ? summarizeTurn(rows) : null);
    if (status === "failed") return [];
    const sent = rows.flatMap(row => row.parts).find(part => isToolPart(part) && toolNameOf(part) === POST_MESSAGE_TOOL && part.state === "output-available");
    return [{
      slot: occurrence.scheduledAt, status, usedTool: scheduledTriggerOf(rows[0]?.parts ?? [])?.usedTool === true,
      sentId: sent && isToolPart(sent) ? sent.toolCallId : "", text: sent && isToolPart(sent) ? replyTextOf(sent.input) ?? "" : "",
    }];
  });
}

/** The first sign of a reader after this time that Waka stores itself. Emoji are only in Slack. */
async function storedSign(reminder: Reminder, chat: Chat, runs: Run[], since: Date): Promise<QuietSign | null> {
  if (reminder.updatedAt > since) return "edit";
  if (await db.query.reminderOccurrence.findFirst({ where: { reminderId: reminder.id, trigger: "manual", createdAt: { gt: since } }, columns: { id: true } })) return "run_now";
  const docs = [...new Set(runs.flatMap(run => [...run.text.matchAll(/\/p\/([\w-]+)/g)].map(match => match[1]!)))];
  if (docs.length && await db.query.chatStateCache.findFirst({
    where: { keyPrefix: DOC_OPENED_PREFIX, cacheKey: { in: docs }, updatedAt: { gt: since } }, columns: { cacheKey: true },
  })) return "doc";
  if (chat.platform === "slack") {
    const app = await db.query.slackConnection.findFirst({ where: { organizationId: reminder.organizationId }, columns: { id: true, botUserId: true, appId: true } });
    if (!app) throw new Error("slack_not_configured");
    const [channelId, thread] = chat.channelId.split(":") as [string, string | undefined];
    const threads = channelId.startsWith("D") ? null : thread ? [thread] : runs.map(run => run.sentId);
    return await personPostedSince(app, channelId, threads, since) ? "reply" : null;
  }
  // Each turn a person starts leaves a charge anchor. One of a scheduled or event run names the message that started it.
  const reply = await db.query.message.findFirst({
    where: {
      chatId: chat.id, role: "user", createdAt: { gt: since },
      RAW: m => sql`starts_with(${m.id}, ${CHARGE_ROW_ID_PREFIX}) AND NOT EXISTS (SELECT 1 FROM message t WHERE t.id = substr(${m.id}, ${CHARGE_ROW_ID_PREFIX.length + 1}))`,
    }, columns: { id: true },
  });
  return reply ? "reply" : null;
}

/** What Waka stores about a task at one of its slots: asked about, or nobody reacted and it may be. Null leaves it as it is. */
export async function readQuietTask(reminder: Reminder, now: Date): Promise<QuietTask | null> {
  const schedule = scheduleFromColumns(reminder);
  const { id, organizationId, createdByUserId: userId, chatId } = reminder;
  if (reminder.status !== "active" || reminder.executionMode !== "turn" || reminder.capMicros !== null || !userId || !chatId || !schedule || !runsMoreThanWeekly(schedule)) return null;
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: QUIET_TASK_PREFIX, cacheKey: id }, columns: { value: true, expiresAt: true } });
  if (row?.expiresAt && row.expiresAt > now) return null;
  const askedAt = row && !row.expiresAt ? new Date(row.value) : null;
  const weekAgo = new Date(now.getTime() - WEEK);
  if (!askedAt && reminder.updatedAt > weekAgo) return null;
  const [chat, member] = await Promise.all([
    db.query.chat.findFirst({ where: { id: chatId, organizationId }, columns: { id: true, platform: true, chatType: true, channelId: true } }),
    db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } }),
  ]);
  if (!chat || !member || !keepsReplies(chat)) return null;
  let since = askedAt;
  if (!since) {
    // In-flight runs have no result to read yet. Keep them in the pace calculation
    // below so a queued weekly occurrence still reserves its slot.
    const last = (await recentRuns(id, 4 * UNREAD_RUNS))
      .filter(run => run.status !== "running" && run.status !== "pending" && run.status !== "unknown")
      .slice(0, UNREAD_RUNS);
    if (last.length < UNREAD_RUNS || !last.every(run => run.status === "delivered" && run.usedTool)) return null;
    since = last[UNREAD_RUNS - 1]!.slot < weekAgo ? last[UNREAD_RUNS - 1]!.slot : weekAgo;
  }
  const runs = await recentRuns(id, 200);
  const sign = await storedSign(reminder, chat, runs, since);
  return sign && !askedAt ? null : { reminder, chat, member: { memberId: member.id, userId }, runs, since, askedAt, sign };
}

/** The pace of each of these tasks that is asked about and got no answer. Emoji count from the next slot on. */
export async function quietPaces(reminders: readonly Reminder[], now = new Date()): Promise<Map<string, WeeklyPace>> {
  if (!reminders.length) return new Map();
  const open = await db.query.chatStateCache.findMany({
    where: { keyPrefix: QUIET_TASK_PREFIX, cacheKey: { in: reminders.map(row => row.id) }, expiresAt: { isNull: true } }, columns: { cacheKey: true },
  });
  const asked = new Set(open.map(row => row.cacheKey));
  const found = await Promise.all(reminders.filter(row => asked.has(row.id)).map(row => readQuietTask(row, now)));
  return new Map(found.flatMap(task => task?.askedAt && !task.sign ? [[task.reminder.id, quietPace({ ...task, askedAt: task.askedAt })]] : []));
}

/** Whether this run is one of a weekly pace. */
export async function ranWeekly(reminderId: string, slot: Date) {
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: QUIET_TASK_PREFIX, cacheKey: reminderId, expiresAt: { isNull: true } }, columns: { value: true } });
  return !!row && slot >= weeklyFrom(new Date(row.value));
}

/** Takes the task's one question in 90 days, and the creator's one a day. It counts as open only once `openQuestion` says that it arrived. */
export async function claimQuestion({ id, createdByUserId, timeZone }: Reminder, now: Date): Promise<boolean> {
  const day = (at: Date) => localNow(at, timeZone).slice(0, 10);
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"waka:quiet-task:" + createdByUserId}, 0))`);
    const asked = await tx.select({ value: cache.value }).from(cache).innerJoin(tables.reminder, eq(tables.reminder.id, cache.cacheKey))
      .where(and(eq(cache.keyPrefix, QUIET_TASK_PREFIX), eq(tables.reminder.createdByUserId, createdByUserId!)));
    if (asked.some(row => day(new Date(row.value)) === day(now))) return false;
    const row = { value: now.toISOString(), expiresAt: new Date(now.getTime() + ASK_AGAIN) };
    const claimed = await tx.insert(cache).values({ keyPrefix: QUIET_TASK_PREFIX, cacheKey: id, ...row })
      .onConflictDoUpdate({ target, set: row, setWhere: lt(cache.expiresAt, now) }).returning({ id: cache.cacheKey });
    return claimed.length > 0;
  });
}

export async function openQuestion(id: string) {
  await db.update(cache).set({ expiresAt: null }).where(question(id));
}

/** Records a confirmed delivered unread notice so the 7-day weekly-pace countdown starts from `now`. */
export async function openDeliveredQuestion(id: string, now: Date) {
  const row = { value: now.toISOString(), expiresAt: null, updatedAt: now };
  await db.insert(cache).values({ keyPrefix: QUIET_TASK_PREFIX, cacheKey: id, ...row })
    .onConflictDoUpdate({ target, set: row });
}

/** Ends an open question. False when it already was, or when the open one is not the one asked at `askedAt`. */
export async function closeQuestion(id: string, now: Date, askedAt?: string): Promise<boolean> {
  const closed = await db.update(cache).set({ expiresAt: new Date(now.getTime() + ASK_AGAIN) })
    .where(and(question(id), isNull(cache.expiresAt), askedAt ? eq(cache.value, askedAt) : undefined)).returning({ id: cache.cacheKey });
  return closed.length > 0;
}

export function captureQuiet(
  reminder: Reminder, channel: string | undefined, action: "asked" | "kept" | "weekly" | "paused",
  answeredBy?: QuietSign | "button" | "console" | "chat", once?: { key: string; at: Date },
) {
  captureProductEvent("waka_quiet_task_changed", { userId: reminder.createdByUserId, orgId: reminder.organizationId, source: "system", ...once },
    { action, channel, answered_by: answeredBy });
}

/** Notes that somebody opened this Doc, at most once an hour. It never says who. */
export async function recordDocOpened(docId: string, now = new Date()) {
  const row = { value: "", updatedAt: now, expiresAt: new Date(now.getTime() + 30 * DAY) };
  await db.insert(cache).values({ keyPrefix: DOC_OPENED_PREFIX, cacheKey: docId, ...row })
    .onConflictDoUpdate({ target, set: row, setWhere: lt(cache.updatedAt, new Date(now.getTime() - HOUR)) });
}

/** Removes what expired, requests to open a Doc included, and the questions about tasks that ended or are gone. */
export async function pruneQuietTasks(now = new Date()) {
  await db.delete(cache).where(and(
    or(
      inArray(cache.keyPrefix, [QUIET_TASK_PREFIX, DOC_OPENED_PREFIX]),
      like(cache.keyPrefix, DOC_REQUEST_PREFIX + "%"),
      like(cache.keyPrefix, DOC_REQUEST_SENT_PREFIX + "%"),
    ),
    lt(cache.expiresAt, now),
  ));
  await db.execute(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${QUIET_TASK_PREFIX}
      AND NOT EXISTS (SELECT 1 FROM reminder r WHERE r.id = cache_key AND r.status IN ('active', 'paused'))
  `);
}
