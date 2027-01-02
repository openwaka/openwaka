import {
  POST_MESSAGE_TOOL,
  SEND_FILE_TOOL,
  canResendTo,
  createReminder,
  db,
  effectiveContextMode,
  ensureChat,
  isCurrentImessageLink,
  isToolPart,
  jobOfThread,
  memberTimeZone,
  memberPhotoUrl,
  minIntervalMinutesForEnv,
  parseScheduleInput,
  readImessageSettings,
  readParts,
  refusedResultOf,
  replyTextOf,
  requireRow,
  runOf,
  scheduledTriggerOf,
  scheduleFromColumns,
  scheduleToInput,
  summarizeTurn,
  tables,
  telegramThreadId,
  toolNameOf,
  whereSql,
  type Database,
  type MessagePart,
  type RunStatus,
  type ScheduledTaskOutcome,
  webThreadId,
} from "@waka/db";
import { runNotSent, WHATSAPP_AWAITING_REPLY } from "@waka/db/turn-outcome";
import { onceAtInZone, parseLocalDateTime, wallToInstant } from "@waka/db/reminder-schedule";
import { FIRST_UPDATE_MAX } from "@waka/protocol/morning-updates";
import { and, desc, sql } from "drizzle-orm";
import { deliverFinalReply } from "../../agent/lib/final-reply";
import { taskThreadUrl } from "./goals-api";
import { reminderRoom } from "../../agent/lib/reminder-room";
import { instructionLocked, withRoomAccess } from "../../agent/lib/room-access";
import type { DeliveryChannel } from "../channels-data";
import { captureProductEvent } from "../analytics/product-server";
import { linkJobTask, ownJobThread } from "../jobs";
import { plannedSlots } from "../reminder-view-model";
import { cancelTrackedReminder, captureReminderCreated, editTrackedReminder } from "../reminder-analytics";
import { aisaTurnLimitMicros } from "../aisa-limit";
import { creditPricing } from "../aisa-price";
import { isUnifiedGoalsEnabled, unifiedGoalsSince } from "../feature-flags";
import { isOnceUnconfirmedRun, onceScheduledRun, runUnderway } from "../unified-goals";
import { continuableRuns } from "../stopped-runs";
import { telegramBotToken } from "../telegram-bot";
import type { OrgActor } from "./org-context";
import { prepareSlackMove, slackTaskChat, slackTaskVisibility, type SlackChoice } from "./reminder-slack-channel";
import {
  asScheduleInput, assertLockedReminderUpdateAllowed, asVisibility, canManageReminder, contextModeFor, destinationSelect,
  INSTRUCTION_MAX, isOwnedBy, isPrivateChatTask, LockedReminderUpdateRejection, parseAisaBudgetMicros, prepareReminderUpdate,
  reminderChannelError, resolveTargetChat, runReminderNow, textField, TITLE_MAX, visibleReminderWhere, type ChatTypeRef,
  type ReminderUpdate,
} from "@waka/db/reminder-management";

export { isPrivateChatTask } from "@waka/db/reminder-management";

export type ReminderRunRecency = {
  id: string;
  executedAt?: Date | string | null;
  finishedAt?: Date | string | null;
  createdAt?: Date | string | null;
};

function recencyMillis(value: Date | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/**
 * Order by actual execution time: occurrence.executedAt, then finishedAt, then createdAt.
 * Break ties by descending ID. Ordering by scheduledAt could put an earlier result first.
 */
function compareReminderRunsByRecency(a: ReminderRunRecency, b: ReminderRunRecency): number {
  const aTime = recencyMillis(a.executedAt) ?? recencyMillis(a.finishedAt) ?? recencyMillis(a.createdAt) ?? 0;
  const bTime = recencyMillis(b.executedAt) ?? recencyMillis(b.finishedAt) ?? recencyMillis(b.createdAt) ?? 0;
  if (aTime !== bTime) return bTime - aTime;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

export function orderReminderRunsByRecency<T extends ReminderRunRecency>(runs: T[]): T[] {
  return [...runs].sort(compareReminderRunsByRecency);
}

/**
 * Filter these tasks with visibleReminderWhere, as /reminders does.
 * The chat page uses the same filter to decide whether to show the task name and instruction for a scheduled turn.
 */
export async function visibleReminderIds(actor: OrgActor, ids: Iterable<string | null | undefined>): Promise<Set<string>> {
  const unique = [...new Set([...ids].filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Set();
  const rows = await db.query.reminder.findMany({ where: { ...visibleReminderWhere(actor), id: { in: unique } }, columns: { id: true } });
  return new Set(rows.map((row) => row.id));
}

/** Load the target chat and creator with the task. */
export const withRelations = (organizationId: string) => ({
  chat: { columns: destinationSelect },
  createdBy: { columns: { id: true, image: true, name: true } },
}) as const;

/** Person shown in lists and run history. */
type PersonView = { id: string; name: string; image: string | null };

function personView(user: { id: string; name: string; image: string | null } | null | undefined): PersonView | null {
  return user ? { id: user.id, name: user.name, image: memberPhotoUrl(user.id, user.image) } : null;
}

/** Limit both the number of sent message bodies per run and the length of each body. */
const RUN_TEXT_LIMIT = 6;
const RUN_TEXT_CHARS = 1000;
/** Number of recent runs to include for each task in the list. */
const REMINDER_RUNS_SHOWN = 10;

export type ReminderRunView = {
  id: string;
  /** One-based run number in occurrence insertion order, including missed and skipped runs. */
  number: number;
  /** schedule marks a scheduled slot. manual means someone clicked Run now. */
  trigger: "schedule" | "manual";
  /** User who clicked Run now, or null for scheduled runs and deleted users. */
  triggeredBy: PersonView | null;
  /** Milliseconds from the start of the turn to the end of the last segment. Null for unstarted, running or unknown outcomes. */
  durationMs: number | null;
  /** One of RUN_STATUSES in @waka/db/turn-outcome, which says what each value means. */
  status: RunStatus;
  taskOutcome?: ScheduledTaskOutcome;
  reason: string | null;
  channel: string | null;
  runAt: string;
  createdAt: string;
  /** Message bodies confirmed sent in this turn (post_message reached output-available). */
  messages: string[];
  /** Names of files confirmed sent in this turn. */
  files: string[];
  /** Present for the task's creator while the run stopped part-way and can be continued in Web chat. */
  continuable?: true;
  /** The creator's job whose conversation the run was in. Only the creator can open it. */
  job?: string;
  canResend?: boolean;
};

type TurnRow = { role: string; status: string | null; error: string | null; parts: MessagePart[] };

/** Measure duration from anchor insertion to the end of the last segment. An unfinished or unknown segment has no end time. */
export function turnDurationMs(rows: ReadonlyArray<{ role: string; createdAt: Date; finishedAt: Date | null }>): number | null {
  const anchor = rows[0];
  const last = rows.filter((row) => row.role === "assistant").at(-1);
  if (!anchor || !last?.finishedAt) return null;
  return Math.max(0, last.finishedAt.getTime() - anchor.createdAt.getTime());
}

/**
 * The message texts and file names a run confirmed sent, for the run row. Only that: the run's status and reason come
 * from runOf and summarizeTurn.
 */
export function turnSentContent(rows: ReadonlyArray<{ role: string; parts: readonly MessagePart[] }>, chars = RUN_TEXT_CHARS): { messages: string[]; files: string[] } {
  const messages: string[] = [];
  const files: string[] = [];
  for (const row of rows) {
    if (row.role !== "assistant") continue;
    for (const part of row.parts) {
      if (!isToolPart(part) || part.state !== "output-available") continue;
      const name = toolNameOf(part);
      if (name !== POST_MESSAGE_TOOL && name !== SEND_FILE_TOOL) continue;
      if (name === POST_MESSAGE_TOOL) {
        const text = replyTextOf(part.input);
        if (text && messages.length < RUN_TEXT_LIMIT) messages.push(Array.from(text).slice(0, chars).join(""));
      } else {
        const output = part.output && typeof part.output === "object" ? (part.output as Record<string, unknown>) : {};
        const filename = typeof output.filename === "string" ? output.filename : "file";
        files.push(filename);
      }
    }
  }
  return { messages, files };
}

/**
 * Return each task's total run count and latest runs by actual execution time, newest first. Use the turn if the
 * occurrence links to a trigger message.
 * Otherwise use the occurrence: pre-start failures and abandoned runs are failed with occurrence.error, slots
 * missed during scheduler downtime are missed, and runs waiting for the chat lock are pending.
 * Callers must select tasks with visibleReminderWhere first. For private chats, return only status and reason,
 * omitting message bodies and filenames. A `readerId` gets whole texts only for results already visible here.
 * `threads` names the chat each started run was in.
 */
export async function loadReminderRuns(
  rows: Array<{ id: string; createdByUserId?: string | null } & ChatTypeRef>,
  limit = REMINDER_RUNS_SHOWN,
  selectedRunIds: readonly string[] = [],
  readerId?: string,
  database: Database = db,
): Promise<{ runs: Map<string, ReminderRunView[]>; totals: Map<string, number>; threads: Map<string, string> }> {
  const result = new Map<string, ReminderRunView[]>();
  const totals = new Map<string, number>();
  const threads = new Map<string, string>();
  if (rows.length === 0) return { runs: result, totals, threads };
  const ids = rows.map((row) => row.id);
  // Include the selected occurrences even when newer scheduled slots have pushed them outside the history window.
  // Number occurrences in insertion order (createdAt, id). Occurrences are retained, so their numbers stay stable.
  const picked = await database.execute<{ id: string; number: bigint; total: bigint; waiting: boolean }>(sql`
    SELECT id, number, total, id IN (
      SELECT value::jsonb #>> '{auth,attributes,scheduledOccurrenceId}' FROM chat_state_cache WHERE key_prefix = 'scheduled-budget'
    ) AS waiting FROM (
      SELECT id,
        row_number() OVER (PARTITION BY "reminderId" ORDER BY "createdAt", id) AS number,
        count(*) OVER (PARTITION BY "reminderId") AS total,
        row_number() OVER (
          PARTITION BY "reminderId"
          ORDER BY COALESCE("executedAt", "scheduledAt") DESC, id DESC
        ) AS rn
      FROM reminder_occurrence
      WHERE "reminderId" = ANY(${sql.param(ids)}::text[])
    ) ranked
    WHERE rn <= ${limit} OR id = ANY(${sql.param([...selectedRunIds])}::text[])
  `, "objects");
  const waiting = new Set(picked.filter(row => row.waiting).map(row => row.id));
  const numberOf = new Map(picked.map((row) => [row.id, Number(row.number)]));
  const occurrences = picked.length
    ? await database.query.reminderOccurrence.findMany({
      where: { id: { in: picked.map((row) => row.id) } },
      with: {
        triggeredBy: { columns: { id: true, image: true, name: true } },
        reminder: { columns: { executionMode: true, visibility: true } },
      },
    })
    : [];
  for (const row of picked) {
    const occurrence = occurrences.find((item) => item.id === row.id);
    if (occurrence) totals.set(occurrence.reminderId, Number(row.total));
  }
  const turnIds = occurrences.flatMap((row) => (row.messageId ? [row.messageId] : []));
  const turnRows = turnIds.length
    ? await database.query.message.findMany({
      where: { turnId: { in: turnIds } },
      orderBy: { seq: "asc" },
      columns: {
        turnId: true,
        role: true,
        status: true,
        error: true,
        parts: true,
        createdAt: true,
        finishedAt: true,
      },
      with: { chat: { columns: { platform: true, channelId: true } } },
    })
    : [];
  const refused = new Set<string>();
  const byTurn = new Map<
    string,
    { platform: string; channelId: string; rows: TurnRow[]; times: Array<{ role: string; createdAt: Date; finishedAt: Date | null }> }
  >();
  for (const row of turnRows) {
    if (row.role === "assistant" && row.status === "failed" && refusedResultOf(row.parts)) refused.add(row.turnId);
    const entry = byTurn.get(row.turnId) ?? {
      platform: row.chat.platform,
      channelId: row.chat.channelId,
      rows: [],
      times: [],
    };
    // A worker can stop after claiming a resend but before recording a receipt.
    const error = row.status === "unknown" && refusedResultOf(row.parts) ? row.chat.platform + "_delivery_unknown" : row.error;
    entry.rows.push({ role: row.role, status: row.status, error, parts: readParts(row.parts) });
    entry.times.push({ role: row.role, createdAt: row.createdAt, finishedAt: row.finishedAt });
    byTurn.set(row.turnId, entry);
  }
  const destinations = new Map(rows.map((row) => [row.id, reminderChannel(row.chat?.platform)]));
  const privateChat = new Set(rows.filter(isPrivateChatTask).map((row) => row.id));
  const listed = new Map<string, Array<{ view: ReminderRunView; recency: ReminderRunRecency }>>();
  for (const occurrence of occurrences) {
    const turn = occurrence.messageId ? byTurn.get(occurrence.messageId) : undefined;
    // The shared rule (turn-outcome.ts): the occurrence until its turn starts, then the turn's outcome.
    const { status: outcome, reason, taskOutcome } = runOf(occurrence, turn ? summarizeTurn(turn.rows) : null, occurrence.reminder.executionMode);
    const status = outcome === "unknown" && waiting.has(occurrence.id) ? "awaiting_continuation" : outcome;
    let messages: string[] = [];
    let files: string[] = [];
    let durationMs: number | null = null;
    if (turn) {
      threads.set(occurrence.id, turn.channelId);
      if (occurrence.reminder.executionMode !== "memory" && !privateChat.has(occurrence.reminderId)) ({ messages, files } = turnSentContent(turn.rows, readerId ? Infinity : undefined));
      if (status !== "running" && status !== "unknown" && status !== "awaiting_continuation") durationMs = turnDurationMs(turn.times);
    }
    const runAt = (occurrence.executedAt ?? occurrence.scheduledAt).toISOString();
    const view: ReminderRunView = {
      id: occurrence.id,
      number: numberOf.get(occurrence.id) ?? 0,
      // Without a member who can review the draft, sending it again always fails too.
      ...(status === "failed" && turn && refused.has(occurrence.messageId!) && reason !== "slack_preview_requires_member" &&
        canResendTo(occurrence.reminder.visibility, turn.rows[0]!.parts) && { canResend: true }),
      trigger: occurrence.trigger === "manual" ? "manual" : "schedule",
      triggeredBy: personView(occurrence.triggeredBy),
      durationMs,
      status,
      taskOutcome,
      reason,
      channel: turn?.platform ?? destinations.get(occurrence.reminderId) ?? "whatsapp",
      runAt,
      createdAt: runAt,
      messages,
      files,
    };
    const list = listed.get(occurrence.reminderId) ?? [];
    list.push({
      view,
      recency: {
        id: occurrence.id,
        executedAt: occurrence.status === "missed" ? occurrence.scheduledAt : (occurrence.executedAt ?? occurrence.scheduledAt),
        createdAt: occurrence.createdAt,
      },
    });
    listed.set(occurrence.reminderId, list);
  }
  for (const [reminderId, list] of listed) {
    result.set(reminderId, [...list].sort((a, b) => compareReminderRunsByRecency(a.recency, b.recency)).map((item) => item.view));
  }
  return { runs: result, totals, threads };
}

function reminderChannel(platform: string | undefined): DeliveryChannel {
  return platform === "teams" || platform === "slack" || platform === "telegram" || platform === "imessage" || platform === "web" ? platform : "whatsapp";
}

type ReminderRecord = typeof tables.reminder.$inferSelect & {
  chat: { platform: string; chatType: string; channelId: string; threadRootId: string } | null;
  createdBy: { id: string; name: string; image: string | null } | null;
};

/** API representation of a task. The schedule matches the write format so the form can send it back directly. */
export function toReminderView(actor: OrgActor, row: ReminderRecord, runs: ReminderRunView[] = [], runCount = runs.length) {
  const schedule = scheduleFromColumns(row);
  const nextRunAt = row.nextRunAt;
  return {
    id: row.id,
    title: row.title,
    instruction: row.instruction,
    status: row.status,
    pausedFor: row.status === "paused" && row.capMicros === null ? row.board?.taskPausedFor ?? null : null,
    schedule: schedule ? scheduleToInput(schedule) : null,
    timeZone: row.timeZone,
    channel: reminderChannel(row.chat?.platform),
    /** The task's target chat; empty for the creator's own conversation. */
    chatId: row.chatId,
    chatType: row.chat?.chatType ?? null,
    /** org is visible to the whole team. personal is visible only to the creator, or only to admins when there is no creator. */
    visibility: row.visibility === "org" ? ("org" as const) : ("personal" as const),
    /** conversation: runs continue the destination chat's session. task: each run starts a fresh session. */
    contextMode: effectiveContextMode(row),
    /** Optional per-run AIsa data spend cap in micro-USD. null keeps the default automatic limits. */
    aisaBudgetMicros: row.aisaBudgetMicros ?? null,
    createdBy: personView(row.createdBy),
    /** Whether the current user created this task. */
    mine: isOwnedBy(actor, row.createdByUserId),
    /** The creator and admins manage visible tasks. Members can also pause an active team task. */
    canManage: canManageReminder(actor, row),
    nextRunAt: nextRunAt ? nextRunAt.toISOString() : null,
    /** Retained for older clients. Reader activity no longer affects the schedule. */
    weeklyFrom: null,
    createdAt: row.createdAt.toISOString(),
    runCount,
    runs: runs.map(run => run.canResend && (!canManageReminder(actor, row) || row.status === "cancelled") ? { ...run, canResend: false } : run),
  };
}

/** How many finished (cancelled or completed) tasks the list returns, newest first. */
export const REMINDER_LIST_FINISHED = 100;

/**
 * SQL predicate for a finished one-time reminder that can be PROVEN to have ended strictly before `since`:
 * 1. `kind = 'once'` and `status IN ('completed', 'cancelled')` (`capMicros IS NULL` is already enforced by visibleReminderWhere).
 * 2. `reminder."updatedAt" < since` (every status change to completed/cancelled updates `updatedAt` via Drizzle).
 * 3. No occurrence is still `pending`, and every `executed` occurrence has at least one assistant message and every
 *    assistant message has `finishedAt IS NOT NULL AND finishedAt < since`. A result held until
 *    the person writes on WhatsApp has a finish time but has not ended.
 * 4. `failed` / `missed` / `skipped` occurrences have no separate end time and are covered by (2).
 * Never uses `scheduledAt` or `executedAt` as an end time.
 */
function provenEndedOnceBeforeSql(since: Date) {
  const cutoff = since.toISOString();
  return sql`(
    ${tables.reminder.kind} = 'once'
    AND ${tables.reminder.status} IN ('completed', 'cancelled')
    AND ${tables.reminder.updatedAt} < ${cutoff}::timestamp
    AND NOT EXISTS (
      SELECT 1 FROM reminder_occurrence o
      WHERE o."reminderId" = ${tables.reminder.id} AND o.status = 'pending'
    )
    AND NOT EXISTS (
      SELECT 1 FROM reminder_occurrence o
      WHERE o."reminderId" = ${tables.reminder.id} AND o.status = 'executed'
        AND (
          o."messageId" IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM message m
            WHERE m."turnId" = o."messageId" AND m.role = 'assistant'
          )
          OR EXISTS (
            SELECT 1 FROM message m
            WHERE m."turnId" = o."messageId" AND m.role = 'assistant'
              AND (
                m."finishedAt" IS NULL OR m."finishedAt" >= ${cutoff}::timestamp
                OR m.error = ${WHATSAPP_AWAITING_REPLY}
              )
          )
        )
    )
  )`;
}

/**
 * Every unfinished (active or paused) task, which the scheduler may still run, plus the newest finished ones.
 * `hasMore`: older finished tasks were left out. With a `window`, `upcoming` says when each active task runs in it.
 * When `unified-goals` is enabled for the team and `WAKA_UNIFIED_GOALS_SINCE` has a valid entry for it, one-time tasks
 * proven to have ended strictly before that instant are omitted without consuming the finished-task cap; direct links
 * still load them by ID.
 */
export async function listRemindersForOrg(actor: OrgActor, window: { from: Date; to: Date } | null = null) {
  const unfinished = ["active", "paused"];
  const query = { with: withRelations(actor.organizationId), orderBy: { createdAt: "desc" as const, id: "desc" as const } };
  const unified = await isUnifiedGoalsEnabled(actor.organizationId);
  const since = unified ? unifiedGoalsSince(actor.organizationId) : null;

  const loadFinished = async (): Promise<ReminderRecord[]> => {
    if (!since) {
      return db.query.reminder.findMany({
        ...query,
        where: { ...visibleReminderWhere(actor), status: { notIn: unfinished } },
        limit: REMINDER_LIST_FINISHED + 1,
      });
    }
    const picked = await db
      .select({ id: tables.reminder.id })
      .from(tables.reminder)
      .where(
        and(
          whereSql("reminder", { ...visibleReminderWhere(actor), status: { notIn: unfinished } }),
          sql`NOT ${provenEndedOnceBeforeSql(since)}`,
        ),
      )
      .orderBy(desc(tables.reminder.createdAt), desc(tables.reminder.id))
      .limit(REMINDER_LIST_FINISHED + 1);
    if (picked.length === 0) return [];
    const ids = picked.map((row) => row.id);
    const loaded = await db.query.reminder.findMany({
      ...query,
      where: { organizationId: actor.organizationId, id: { in: ids } },
    });
    const byId = new Map(loaded.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  };

  const [open, finished] = await Promise.all([
    db.query.reminder.findMany({ ...query, where: { ...visibleReminderWhere(actor), status: { in: unfinished } } }),
    loadFinished(),
  ]);
  const hasMore = finished.length > REMINDER_LIST_FINISHED;
  const rows = [...open, ...finished.slice(0, REMINDER_LIST_FINISHED)].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const { runs, totals } = await loadReminderRuns(rows);
  const items = rows.map((row) => toReminderView(actor, row, runs.get(row.id) ?? [], totals.get(row.id) ?? 0));
  const targets: Array<{ platform: "web" | "whatsapp" | ChatAppTarget }> = [{ platform: "web" }];
  const [whatsappError, chatApps] = await Promise.all([
    reminderChannelError({ organizationId: actor.organizationId, creatorUserId: actor.userId, chatId: null }),
    ownChatAppChats(actor),
  ]);
  if (!whatsappError) targets.push({ platform: "whatsapp" });
  for (const platform of ["telegram", "imessage"] as const) if (chatApps[platform]) targets.push({ platform });
  const now = new Date();
  return {
    items,
    empty: items.length === 0,
    hasMore,
    ...(window && { upcoming: items.flatMap((item) => {
      const at = plannedSlots(item, window.from, window.to, now);
      return at.length ? [{ id: item.id, at: at.map((slot) => slot.toISOString()) }] : [];
    }) }),
    targets,
    aisaEnabled: Boolean(process.env.AISA_API_KEY?.trim()),
    aisaTurnLimitMicros: aisaTurnLimitMicros(),
    aisaPricing: creditPricing(),
    minIntervalMinutes: minIntervalMinutesForEnv(),
  };
}

/** How long a run that needs a look stays on the Activity page. */
const RUN_PROBLEM_DAYS = 7;

export type RunProblem = Pick<ReminderRunView, "id" | "status" | "taskOutcome" | "reason"> & { taskId: string; title: string; at: string; direct: boolean };

/**
 * The member's own tasks whose latest run failed, was missed, was blocked or asks whether to continue, also when it was
 * dismissed. A newer run replaces the older one, so a task that works again leaves the list by itself.
 */
export async function listRunProblems(actor: OrgActor): Promise<RunProblem[]> {
  const recent = await db.execute<{ id: string }>(sql`
    SELECT r.id FROM reminder r WHERE r."organizationId" = ${actor.organizationId} AND r."createdByUserId" = ${actor.userId}
      AND r."capMicros" IS NULL AND r."executionMode" = 'turn' AND r.status <> 'cancelled'
      AND EXISTS (SELECT 1 FROM reminder_occurrence o WHERE o."reminderId" = r.id
        AND COALESCE(o."executedAt", o."scheduledAt") > now() - ${RUN_PROBLEM_DAYS} * interval '1 day')
  `, "objects");
  if (!recent.length) return [];
  const rows = await db.query.reminder.findMany({
    where: { organizationId: actor.organizationId, id: { in: recent.map((row) => row.id) } }, columns: { id: true, title: true, chatId: true }, with: { chat: { columns: destinationSelect } },
  });
  const { runs } = await loadReminderRuns(rows, 1);
  const since = Date.now() - RUN_PROBLEM_DAYS * 86_400_000;
  return rows.flatMap((row) => {
    const run = runs.get(row.id)?.[0];
    if (!run || Date.parse(run.runAt) < since) return [];
    if (!runNotSent(run.status) && run.status !== "awaiting_continuation" && run.taskOutcome !== "blocked" && run.reason !== "approval_required") return [];
    return [{ id: run.id, taskId: row.id, title: row.title, at: run.runAt, status: run.status, taskOutcome: run.taskOutcome, reason: run.reason, direct: isPrivateChatTask(row) }];
  });
}

/** One run of the member's own task. Null for anyone else's, also for an admin. */
export async function ownRun(actor: Pick<OrgActor, "organizationId" | "userId">, runId: string) {
  const run = await db.query.reminderOccurrence.findFirst({
    where: { id: runId, reminder: { organizationId: actor.organizationId, createdByUserId: actor.userId } },
    columns: { id: true }, with: { message: { columns: { parts: true } }, reminder: { columns: { id: true, title: true, instruction: true, chatId: true }, with: { chat: { columns: destinationSelect } } } },
  });
  if (!run) return null;
  // As the task was called then. Its new title may be private.
  const title = (run.message && scheduledTriggerOf(readParts(run.message.parts))?.title) ?? run.reminder.title;
  return { ...run, title };
}

/** Number of recent runs included in each detail response. */
const REMINDER_DETAIL_RUNS = 50;

/** Return the task with its latest 50 runs, the selected run, and total run count, or null if it is not visible. */
export async function getReminderDetailForOrg(actor: OrgActor, reminderId: string, selectedRunId: string | null = null) {
  const row = await getReminderForOrg(actor, reminderId);
  if (!row) return null;
  const { runs, totals, threads } = await loadReminderRuns([row], REMINDER_DETAIL_RUNS, selectedRunId ? [selectedRunId] : []);
  const list = runs.get(row.id) ?? [];
  const mine = isOwnedBy(actor, row.createdByUserId);
  const kept = mine ? await continuableRuns({ orgId: actor.organizationId, userId: actor.userId }, list.map((run) => run.id)) : new Set<string>();
  const sourceUrl = mine && row.chat && ["slack", "teams"].includes(row.chat.platform) && await isUnifiedGoalsEnabled(actor.organizationId)
    ? await taskThreadUrl(actor, row.chat).catch(() => undefined) : undefined;
  const view = toReminderView(actor, row, list.map((run) => {
    const job = mine ? jobOfThread(threads.get(run.id))?.jobId : undefined;
    return { ...run, ...(kept.has(run.id) && { continuable: true as const }), ...(job && { job }) };
  }), totals.get(row.id) ?? 0);
  return { ...view, ...(sourceUrl && { sourceUrl }) };
}

/** For someone who can edit a task: the shared room it posts to, and whether its instruction is locked for them. Null when the task is not visible. */
export async function getReminderRoomForOrg(actor: OrgActor, reminderId: string) {
  const row = await getReminderForOrg(actor, reminderId);
  if (!row) return null;
  if (!canManageReminder(actor, row)) return { room: undefined, instructionLocked: true };
  const [room, locked] = await Promise.all([reminderRoom(actor.organizationId, row.chat), instructionLocked(actor, row)]);
  return { room, instructionLocked: locked };
}

type ChatAppTarget = "telegram" | "imessage";

/**
 * The creator's own private Telegram and iMessage chats, as the reminder tool records them when the task is made in that
 * chat, while the app is set up and the account is linked. Delivery checks the link again on every run.
 */
export async function ownChatAppChats(actor: Pick<OrgActor, "organizationId" | "userId">) {
  const member = await db.query.member.findFirst({
    where: { organizationId: actor.organizationId, userId: actor.userId },
    columns: { id: true },
    with: { whatsappBinding: { columns: { waUserId: true } }, telegramBinding: { columns: { telegramUserId: true, boundAt: true } }, imessageBinding: { columns: { handle: true, line: true, threadId: true } } },
  });
  const telegramUserId = member?.telegramBinding?.boundAt ? member.telegramBinding.telegramUserId : null;
  const imessage = member?.imessageBinding;
  const imessageThreadId = imessage?.threadId && isCurrentImessageLink(imessage, readImessageSettings()?.line ?? null) ? imessage.threadId : null;
  return {
    memberId: member?.id ?? null,
    waUserId: member?.whatsappBinding?.waUserId,
    telegram: telegramUserId && telegramBotToken() ? telegramThreadId(telegramUserId) : null,
    imessage: imessageThreadId,
  };
}

/** Default to org for a target chat or personal for delivery to the creator's own private chat. */
export function defaultVisibility(chatId: string | null): "org" | "personal" {
  return chatId ? "org" : "personal";
}

/**
 * Console creation targets the creator's own web chat or linked WhatsApp, Telegram or iMessage conversation, or with
 * `platform: "slack"` their own Slack DM with Waka or the channel in `channelId`.
 * `job` names one of the creator's jobs; with `platform: "web"`, results go to that conversation.
 * `firstResult` is what the creator has just seen of it, as Markdown. It goes to their Slack DM at once.
 * The creator's time zone (theirs, else the team's, else UTC) is captured on the task.
 */
export async function createReminderForOrg(
  actor: OrgActor,
  body: { entryPoint?: unknown; setupTemplate?: unknown; title?: unknown; instruction?: unknown; schedule?: unknown; chatId?: unknown; platform?: unknown; channelId?: unknown; firstResult?: unknown; job?: unknown; visibility?: unknown; contextMode?: unknown; aisaBudgetMicros?: unknown },
  now = new Date(),
) {
  const title = textField(body.title, TITLE_MAX);
  if (!title) return { ok: false as const, error: "title_required" as const };
  const instruction = textField(body.instruction, INSTRUCTION_MAX);
  if (!instruction) return { ok: false as const, error: "instruction_required" as const };
  let timeZone = await memberTimeZone(actor.organizationId, actor.userId);
  let schedule = asScheduleInput(body.schedule);
  if (schedule.kind === "once" && typeof schedule.at === "string" && schedule.at.endsWith("Z")) {
    const utc = parseLocalDateTime(schedule.at.slice(0, -1));
    if (!utc) return { ok: false as const, error: "schedule_at_invalid" as const };
    const local = onceAtInZone(wallToInstant(utc, "UTC"), timeZone);
    schedule = { ...schedule, at: local.at };
    timeZone = local.timeZone;
  }
  const parsed = parseScheduleInput(schedule, timeZone, now, {
    minIntervalMinutes: minIntervalMinutesForEnv(),
  });
  if (!parsed.ok) return { ok: false as const, error: parsed.error };
  const target = resolveTargetChat(body.chatId);
  const platforms: unknown[] = ["web", "whatsapp", "telegram", "imessage", "slack"];
  if (!target.ok || (body.platform !== undefined && !platforms.includes(body.platform))) {
    return { ok: false as const, error: "target_invalid" as const };
  }
  const inSlack = body.platform === "slack";
  const visibility = inSlack ? slackTaskVisibility(body)
    : body.visibility === undefined ? defaultVisibility(target.chatId) : asVisibility(body.visibility);
  if (!visibility) return { ok: false as const, error: "visibility_invalid" as const };
  // Every run starts a new message in Slack, so there is no conversation to go on with, as for a team task.
  const contextMode = contextModeFor(body.contextMode, inSlack ? "org" : visibility);
  if (!contextMode.ok) return { ok: false as const, error: "context_mode_invalid" as const };
  const firstResult = textField(body.firstResult, FIRST_UPDATE_MAX);
  if (body.firstResult !== undefined && (!firstResult || !inSlack || visibility === "org")) return { ok: false as const, error: "first_result_invalid" as const };
  const aisaBudget = parseAisaBudgetMicros(body.aisaBudgetMicros);
  if (!aisaBudget.ok) return { ok: false as const, error: aisaBudget.error };
  const jobThread = body.job === undefined ? null : await ownJobThread(actor, body.job);
  if (body.job !== undefined && !jobThread) return { ok: false as const, error: "target_invalid" as const };
  let chatId: string | null = target.chatId;
  const slackChat = inSlack ? await slackTaskChat(actor, body, title) : null;
  if (slackChat && !slackChat.ok) return slackChat;
  const post = slackChat?.post;
  if (slackChat) {
    chatId = slackChat.chatId;
  } else if (body.platform === "web") {
    const member = await db.query.member.findFirst({ where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { id: true } }).then((row) => row ?? null);
    if (!member) return { ok: false as const, error: "channel_not_connected" as const };
    const chat = await ensureChat({
      organizationId: actor.organizationId, platform: "web", channelId: jobThread ?? webThreadId(member.id), threadRootId: member.id, chatType: "p2p",
    });
    chatId = chat.id;
  } else if (body.platform === "telegram" || body.platform === "imessage") {
    const own = await ownChatAppChats(actor);
    const channelId = own[body.platform];
    if (!own.memberId || !channelId) return { ok: false as const, error: "channel_not_connected" as const };
    const chat = await ensureChat({
      organizationId: actor.organizationId, platform: body.platform, channelId, threadRootId: own.memberId, chatType: "p2p",
    });
    chatId = chat.id;
  } else {
    const channelError = await reminderChannelError({
      organizationId: actor.organizationId, creatorUserId: actor.userId, chatId,
    });
    if (channelError) return { ok: false as const, error: channelError };
  }
  const reminder = await createReminder({
    organizationId: actor.organizationId,
    createdByUserId: actor.userId,
    chatId,
    visibility,
    contextMode: inSlack ? "task" : contextMode.mode,
    aisaBudgetMicros: aisaBudget.value ?? null,
    title,
    instruction,
    timeZone,
    schedule: parsed.schedule,
    now,
  });
  await linkJobTask(jobThread, reminder.id);
  const entry = body.entryPoint;
  const channel = typeof body.platform === "string" ? body.platform : "whatsapp";
  captureReminderCreated(reminder, channel, "web", entry === "form" || entry === "duplicate" || entry === "setup" || entry === "start" ? entry : "api");
  const created = await db.query.reminder.findFirst({ where: { id: reminder.id }, with: withRelations(actor.organizationId) }).then(requireRow);
  if (created.kind === "once" && (body.setupTemplate === "default" || body.setupTemplate === "edited")) {
    captureProductEvent("waka_setup_try_started", { userId: actor.userId, orgId: actor.organizationId, key: created.id, at: created.createdAt },
      { channel: reminderChannel(created.chat?.platform), edited: body.setupTemplate === "edited" });
  }
  // The task exists by now. A message that Slack did not confirm may have arrived, so it is reported and never sent again.
  const firstResultSent = firstResult && post ? await deliverFinalReply("slack", () => post(firstResult), undefined,
    { userId: actor.userId, orgId: actor.organizationId, source: actor.source, key: reminder.id }, "rate-limit").then(() => true, () => false) : undefined;
  return { ok: true as const, reminder: toReminderView(actor, created), firstResultSent };
}

async function getReminderForOrg(actor: OrgActor, reminderId: string) {
  return db.query.reminder
    .findFirst({
      where: { id: reminderId, ...visibleReminderWhere(actor) },
      with: withRelations(actor.organizationId),
    })
    .then((row) => row ?? null);
}

// The scheduler takes the same reminder lock before admitting a turn. An admitted one-off is
// already marked completed, even while its assistant message still has no outcome.
class CompletionStopped extends Error {
  constructor(readonly reason: "reminder_sending" | "already_completed" | "conflict") { super(reason); }
}

async function completionGuard(locked: typeof tables.reminder.$inferSelect, tx: Database, clearing = false) {
  if (locked.kind !== "once") return;
  // A stale failure action must never cancel a reminder that has since been rescheduled.
  if (clearing && locked.status === "active") throw new CompletionStopped("conflict");
  if (locked.status !== "completed") return;
  const { runs } = await loadReminderRuns([locked], REMINDER_RUNS_SHOWN, [], undefined, tx);
  const run = onceScheduledRun({ simulationHistory: runs.get(locked.id) ?? [] });
  if (run && runUnderway(run, new Date())) throw new CompletionStopped("reminder_sending");
  if (!isOnceUnconfirmedRun(run)) throw new CompletionStopped("already_completed");
}

/**
 * Update title, instruction, schedule, target (chatId, or null for the creator's own private chat), visibility or
 * pause status. Interpret the schedule in the task's existing time zone.
 * `platform: "slack"` moves the creator's own task to Slack: to the channel in `channelId`, which makes it a team task,
 * or without one to their own DM with Waka.
 * A workspace member may pause a team task. Other edits require its creator or an admin.
 * Only the creator can change visibility. Even admins cannot make someone else's task personal or public.
 * Chat-app tasks reject retargeting with private_chat_task, and instruction edits by non-creators too. Exception: on a
 * team task in a channel or group, an admin who can open it can edit the instruction (else room_access_required). A new target requires a connected channel and no requested run waiting to start (run_pending).
 */
export async function updateReminderForOrg(
  actor: OrgActor,
  reminderId: string,
  body: ReminderUpdate & SlackChoice,
  now = new Date(),
  markComplete = false,
) {
  const existing = await getReminderForOrg(actor, reminderId);
  const editor = await withRoomAccess(actor, existing, body.instruction);
  const move = body.platform === "slack";
  const prepared = await (move ? prepareSlackMove : prepareReminderUpdate)(editor, existing, body, now);
  if (!prepared.ok) return { ok: false as const, error: prepared.error };
  const checkCompletion = markComplete && body.status === "paused" && await isUnifiedGoalsEnabled(actor.organizationId);
  let updated;
  try {
    updated = await editTrackedReminder(actor, "web", move ? "slack" : reminderChannel(existing?.chat?.platform), reminderId, prepared.patch, now,
      async (locked, tx) => {
        await assertLockedReminderUpdateAllowed(tx, editor, locked, prepared.patch);
        if (checkCompletion) await completionGuard(locked, tx);
      });
  } catch (error) {
    if (error instanceof LockedReminderUpdateRejection) return { ok: false as const, error: error.code };
    if (!(error instanceof CompletionStopped)) throw error;
    if (error.reason !== "already_completed") return { ok: false as const, error: error.reason };
    updated = existing;
  }
  if (!updated) return { ok: false as const, error: "not_found" as const };
  const reloaded = await getReminderForOrg(actor, updated.id);
  if (!reloaded) return { ok: false as const, error: "not_found" as const };
  return { ok: true as const, reminder: toReminderView(actor, reloaded) };
}

/**
 * Run now inserts a pending manual occurrence with the caller's identity. Eve claims it and runs a turn. The web
 * app calls neither the model nor the messaging service.
 * Only creators and admins can trigger a run, and only the creator that of a private-chat task (private_chat_task).
 */
export async function runReminderNowForOrg(actor: OrgActor, reminderId: string) {
  const task = await getReminderForOrg(actor, reminderId);
  const run = await runReminderNow(actor, task);
  if (task && run.ok && !run.reused) {
    captureProductEvent("waka_scheduled_run_requested", {
      userId: actor.userId, orgId: actor.organizationId, source: actor.source, key: run.occurrenceId,
    }, { channel: reminderChannel(task.chat?.platform), trigger: "manual", context_mode: effectiveContextMode(task) });
  }
  return run;
}

/** Only the creator or an admin can cancel. Cancellation is final and retains the task and its run history. */
export async function cancelReminderForOrg(actor: OrgActor, reminderId: string, markComplete = false) {
  const existing = await getReminderForOrg(actor, reminderId);
  if (!existing) return { ok: false as const, error: "not_found" as const };
  if (!canManageReminder(actor, existing)) return { ok: false as const, error: "forbidden" as const };
  let cancelled;
  try {
    const checkCompletion = markComplete && await isUnifiedGoalsEnabled(actor.organizationId);
    cancelled = await cancelTrackedReminder(actor, "web", reminderChannel(existing.chat?.platform), reminderId, existing.visibility,
      undefined, checkCompletion ? (locked, tx) => completionGuard(locked, tx, true) : undefined);
  } catch (error) {
    if (error instanceof LockedReminderUpdateRejection) return { ok: false as const, error: error.code };
    if (!(error instanceof CompletionStopped)) throw error;
    if (error.reason !== "already_completed") return { ok: false as const, error: error.reason };
    cancelled = existing;
  }
  const reloaded = cancelled && await getReminderForOrg(actor, reminderId);
  if (!reloaded) return { ok: false as const, error: "not_found" as const };
  return { ok: true as const, reminder: toReminderView(actor, reloaded) };
}
