import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { CHARGE_ROW_ID_PREFIX, ensureChat } from "./chat";
import { db, transaction, type Database } from "./client";
import { billingEnabled, readCreditMarkup } from "./credits";
import { chat, eventHandler, message, reminder, reminderOccurrence, slackConnection } from "./schema";

export type GoalRow = typeof reminder.$inferSelect;
type Board = NonNullable<GoalRow["board"]>;
export type GoalActor = {
  organizationId: string; userId: string; memberId: string; threadId: string; teamId: string;
  wakeId?: string; personalAccountsOnly?: boolean;
};
type Creator = Pick<GoalActor, "organizationId" | "userId" | "memberId">;
type CreatorChange = { action: "pause" | "stop" | "resume" } | { action: "cap"; capMicros: bigint };
type GoalChange = CreatorChange
  | { action: "check"; at: Date }
  | { action: "update"; plan: Board["plan"]; progress: string; waitingFor?: string }
  | { action: "finish"; result: string; plan?: Board["plan"] };

// All charges, including child runs and late async settlements, use the submitting turn's
// content-free anchor. Round markup per charge, as in markedUpMicros. No interactive turns.
export async function goalSpend(organizationId: string, id: string, tx: Database = db) {
  const [sum] = await tx.execute<{ spent: string }>(sql`
    SELECT COALESCE(SUM(round(m."costMicrosUsd" * ${readCreditMarkup()}::numeric)), 0)::text AS spent
    FROM reminder_occurrence o JOIN message m ON m."turnId" = ${CHARGE_ROW_ID_PREFIX} || o."messageId"
    WHERE o."reminderId" = ${id} AND m."organizationId" = ${organizationId} AND m.role = 'assistant'
  `, "objects");
  return BigInt(sum.spent);
}

async function membership(tx: Database, actor: Creator, teamId?: string) {
  const { organizationId, userId, memberId } = actor;
  const current = await tx.query.member.findFirst({ where: { organizationId, userId, id: memberId }, columns: { role: true } });
  if (!current || (teamId !== undefined && !await tx.query.slackConnection.findFirst({ where: { organizationId, slackTeamId: teamId }, columns: { id: true } }))) {
    throw new Error("A current member is required.");
  }
  return current;
}

// Only verified Slack requests can see a shared thread. The console always uses
// the current creator's own chat rows, even for an admin.
function scope(actor: Creator, thread?: GoalActor) {
  return and(eq(reminder.organizationId, actor.organizationId), isNotNull(reminder.capMicros),
    eq(chat.organizationId, actor.organizationId), eq(chat.platform, "slack"),
    thread ? and(eq(chat.channelId, thread.threadId),
      thread.threadId.startsWith("D") ? eq(chat.threadRootId, actor.memberId) : eq(reminder.visibility, "org"),
      thread.wakeId ? eq(reminder.id, thread.wakeId) : undefined)
      : and(eq(reminder.createdByUserId, actor.userId), eq(chat.threadRootId, actor.memberId)));
}

// Shared Slack threads have one chat per speaker. Exclude other goals by the
// workspace and full Slack thread address instead of comparing member-bound chat IDs.
export async function sharedThreadHasGoal(organizationId: string, threadId: string, tx: Database = db) {
  const [row] = await tx.select({ id: reminder.id }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
    .where(and(eq(reminder.organizationId, organizationId), eq(chat.organizationId, organizationId),
      eq(chat.platform, "slack"), eq(chat.channelId, threadId), isNotNull(reminder.capMicros),
      inArray(reminder.status, ["active", "paused"]))).limit(1);
  return !!row;
}

async function selectGoals(actor: Creator, id?: string, thread?: GoalActor) {
  await membership(db, actor, thread?.teamId);
  const rows = await db.select({ reminder }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
    .where(and(scope(actor, thread), id !== undefined ? eq(reminder.id, id) : undefined)).orderBy(desc(reminder.createdAt), desc(reminder.id));
  return rows.map(row => row.reminder);
}

export function listGoals(actor: GoalActor, id?: string) {
  return selectGoals(actor, id, actor);
}

export function listOwnGoals(actor: Creator) {
  return selectGoals(actor);
}

export async function readOwnGoal(actor: Creator, id: string) {
  const [row] = await selectGoals(actor, id);
  return row ? { ...row, spentMicros: await goalSpend(actor.organizationId, row.id) } : null;
}

function slot(at = new Date(Date.now() + 60_000)) {
  if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) throw new Error("Choose a future check time.");
  const next = new Date(Math.ceil(at.getTime() / 60_000) * 60_000);
  return { localStart: next, nextRunAt: next };
}

export async function startGoal(actor: GoalActor, input: { title: string; instruction: string; capMicros: bigint; plan: string[] }) {
  if (actor.wakeId || !/^[DCG][A-Z0-9]+:\d+\.\d+$/.test(actor.threadId)) throw new Error("Start in an internal Slack thread.");
  return transaction(async tx => {
    await membership(tx, actor, actor.teamId);
    const direct = actor.threadId.startsWith("D");
    if (!direct) {
      // Serialize starts by installation. The per-chat unique index alone only covers a single speaker.
      await tx.select({ id: slackConnection.id }).from(slackConnection)
        .where(eq(slackConnection.organizationId, actor.organizationId)).for("update");
      if (await sharedThreadHasGoal(actor.organizationId, actor.threadId, tx)) throw new Error("This thread already has an unfinished goal.");
    }
    const target = await ensureChat({ organizationId: actor.organizationId, platform: "slack", channelId: actor.threadId,
      chatType: direct ? "p2p" : "group", threadRootId: actor.memberId }, tx);
    const [created] = await tx.insert(reminder).values({
      title: input.title, instruction: input.instruction, capMicros: input.capMicros,
      board: { plan: input.plan.map(step => ({ step, done: false })), log: [] },
      organizationId: actor.organizationId, createdByUserId: actor.userId, chatId: target.id,
      visibility: direct ? "personal" : "org", kind: "once", timeZone: "UTC", contextMode: "conversation", ...slot(),
    }).onConflictDoNothing().returning();
    if (!created) throw new Error("This thread already has an unfinished goal.");
    return created;
  });
}

export function changeOwnGoal(actor: Creator, id: string, change: CreatorChange) {
  if (!["pause", "resume", "stop", "cap"].includes(change.action)) throw new Error("This goal change is unavailable.");
  return applyChange(actor, id, change);
}

export function changeGoal(actor: GoalActor, id: string, change: GoalChange) {
  return applyChange(actor, id, change, actor);
}

function appendLog(board: Board, entry: string) {
  const text = entry.length > 500 ? entry.slice(0, 499) + "…" : entry;
  if (board.log.at(-1)?.text === text) return board.log;
  return [...board.log, { at: new Date().toISOString(), text }].slice(-50);
}

const version = sql`${reminder.scheduleVersion} + 1`;
async function applyChange(actor: Creator, id: string, change: GoalChange, thread?: GoalActor) {
  return transaction(async tx => {
    const { role } = await membership(tx, actor, thread?.teamId);
    const [result] = await tx.select({ reminder }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
      .where(and(scope(actor, thread), eq(reminder.id, id), inArray(reminder.status, ["active", "paused"]))).for("update", { of: reminder });
    const row = result?.reminder;
    const owner = row?.createdByUserId === actor.userId;
    if (!row || (!owner && !(role === "admin" && change.action === "cap")) ||
        (thread?.wakeId && (row.status !== "active" || !["update", "check", "finish", "pause"].includes(change.action)))) {
      throw new Error("This goal change is unavailable.");
    }
    const save = async (patch: Partial<typeof reminder.$inferInsert>) => {
      const [saved] = await tx.update(reminder).set({ ...patch, scheduleVersion: version }).where(eq(reminder.id, id)).returning();
      return saved;
    };
    if (change.action === "pause" || change.action === "finish" || change.action === "stop") {
      if (change.action !== "pause") {
        // The event subscription sweep reconciles sources that lost their last handler.
        await tx.delete(eventHandler).where(eq(eventHandler.reminderId, id));
      }
      if (change.action === "finish") {
        const board = row.board!;
        return save({ status: "completed", nextRunAt: null, board: {
          plan: change.plan ?? board.plan, result: change.result, log: appendLog(board, change.result),
        } });
      }
      return save({ status: change.action === "pause" ? "paused" : "cancelled", nextRunAt: null });
    }
    if (change.action === "cap" || change.action === "resume") {
      const spent = billingEnabled() ? await goalSpend(actor.organizationId, id, tx) : BigInt(0);
      const capMicros = change.action === "cap" ? change.capMicros : row.capMicros!;
      if (capMicros <= spent) throw new Error("Choose a cap above the credits already spent.");
      const resume = owner && row.status === "paused" && (change.action === "resume" || spent >= row.capMicros!);
      return save({ capMicros, ...(resume && { status: "active", ...slot() }) });
    }
    if (row.status !== "active") throw new Error("Resume the goal first.");
    if (change.action === "check") return save(slot(change.at));
    if (change.action === "update") return save({ board: {
      plan: change.plan, progress: change.progress, waitingFor: change.waitingFor, approval: row.board!.approval, log: appendLog(row.board!, change.progress),
    } });
    throw new Error("Unknown goal action.");
  });
}

/** Record the card that waits for the creator in this thread, or clear it. Only the creator's own page shows it. */
export async function setGoalApproval(actor: GoalActor, approval: string | null) {
  const own = db.select({ id: reminder.id }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
    .where(and(scope(actor, actor), eq(reminder.createdByUserId, actor.userId), inArray(reminder.status, ["active", "paused"])));
  await db.update(reminder).set({ board: approval === null ? sql`${reminder.board} - 'approval'`
    : sql`jsonb_set(${reminder.board}, '{approval}', to_jsonb(${approval.slice(0, 500)}::text))` }).where(inArray(reminder.id, own));
}

export async function pauseGoal(organizationId: string, id: string, cap?: bigint, tx: Database = db) {
  const [changed] = await tx.update(reminder).set({ status: "paused", nextRunAt: null, scheduleVersion: version })
    .where(and(eq(reminder.organizationId, organizationId), eq(reminder.id, id), eq(reminder.status, "active"),
      cap === undefined ? isNotNull(reminder.capMicros) : eq(reminder.capMicros, cap))).returning({ id: reminder.id });
  return !!changed;
}

const MAX_FAILED_WAKES = 6;

/** Error codes of the wakes that failed in a row just before this one, newest first. */
export async function goalFailures(id: string, segmentId: string) {
  const runs = await db.select({ status: message.status, error: message.error }).from(reminderOccurrence)
    .innerJoin(message, and(eq(message.turnId, reminderOccurrence.messageId), eq(message.role, "assistant")))
    .where(and(eq(reminderOccurrence.reminderId, id), ne(message.id, segmentId)))
    .orderBy(desc(message.createdAt), desc(message.id)).limit(MAX_FAILED_WAKES);
  const end = runs.findIndex(run => run.status !== "failed");
  return (end < 0 ? runs : runs.slice(0, end)).map(run => run.error);
}

/**
 * Give a goal without a next check one: in an hour, or later after each failure in a row, up to a day.
 * `missed`: a wake never ran, perhaps for an event that will not come again, so a later check moves up too.
 */
export async function ensureGoalCheck(organizationId: string, id: string, failures = 0, missed = false) {
  const hours = Math.min(2 ** failures, 24);
  const next = slot(new Date(Date.now() + hours * 3600_000));
  const [changed] = await db.update(reminder).set({ ...next, scheduleVersion: version })
    .where(and(eq(reminder.organizationId, organizationId), eq(reminder.id, id), isNotNull(reminder.capMicros),
      eq(reminder.status, "active"), missed ? or(isNull(reminder.nextRunAt), gt(reminder.nextRunAt, next.nextRunAt)) : isNull(reminder.nextRunAt))).returning({ id: reminder.id });
  if (changed) console.warn(`Goal ${missed ? "missed a wake" : "had no next check"}. Scheduled one in ${hours} h.`);
}
