import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, type Database } from "./client";
import type { GoalRow } from "./goals";
import { chat, chatParticipant, chatStateCache, reminder } from "./schema";

/** A snapshot of public board fields at the start of the current sharing period. No chat text or tool output. */
export type GoalShare = {
  id: string;
  at: string;
  names: string[] | null;
  progress: string;
  done: number;
  total: number;
  waiting: string;
  partialHistory?: true;
};

/** Keep old file URLs and their labels out of shared progress, deliverables and model inputs. */
export function visibleGoalBoard(board: GoalRow["board"]) {
  if (!board?.shareId) return board;
  const share = board.shareId;
  const clean = (text: string) => text.split("\n").filter(line =>
    [...line.matchAll(/\/api\/orgs\/[^/\s]+\/(?:files|uploads)\/[^\s)>]+/gi)].every(([path]) => path.includes("&share=" + share))
  ).join("\n");
  return {
    ...board, progress: board.progress && clean(board.progress), waitingFor: board.waitingFor && clean(board.waitingFor),
    approval: board.approval && clean(board.approval), result: board.result && clean(board.result),
    plan: board.plan.map(item => ({ ...item, step: clean(item.step) })),
    log: board.log.map(item => ({ ...item, text: clean(item.text) })).filter(item => item.text),
  };
}

/** Select both in the same statement as the grants. Losing either side must never reopen the old conversation. */
export const goalShareColumns = {
  boundary: sql<string | null>`${reminder.board} ->> 'shareId'`,
  snapshot: sql<string | null>`(select value from chat_state_cache where key_prefix = 'web'
    and cache_key = 'goal-share:' || ${chat.channelId} and expires_at is null)`,
};

export function readGoalShare({ boundary, snapshot }: { boundary: string | null; snapshot: string | null }): GoalShare | undefined | null {
  if (boundary === null && snapshot === null) return;
  let share: GoalShare;
  try { share = JSON.parse(snapshot ?? "null"); } catch { return null; }
  if (!share || !boundary || !/^[a-f0-9-]{36}$/.test(boundary) || share.id !== boundary ||
    !Number.isFinite(Date.parse(share.at)) || typeof share.progress !== "string" || typeof share.waiting !== "string" ||
    !Number.isInteger(share.done) || !Number.isInteger(share.total) ||
    !(share.names === null || (Array.isArray(share.names) && share.names.every(name => typeof name === "string")))) {
    return null;
  }
  return share;
}

export type ShareAttempt = { id: string; names: string[] | null; due: number; failed: boolean };
type Attempt = Omit<ShareAttempt, "failed"> & { goal: string; memberIds: string[] | null };
const attemptKey = (thread: string) => and(eq(chatStateCache.keyPrefix, "web"), eq(chatStateCache.cacheKey, "goal-share-pending:" + thread));
// after() may run a little late. An interrupted request must never grant access on a later page read.
const executionWindow = 3000;
const nowMs = sql<number>`ceil(extract(epoch from clock_timestamp()) * 1000)::float8`;

async function attemptOf(tx: Database, thread: string) {
  const [record] = await tx.select({ value: chatStateCache.value, now: nowMs }).from(chatStateCache)
    .where(and(attemptKey(thread), sql`expires_at > clock_timestamp()`));
  if (!record) return;
  const attempt = JSON.parse(record.value) as Attempt;
  return { ...attempt, failed: record.now > attempt.due + executionWindow, now: record.now };
}

export async function pendingGoalShare(thread: string, goal: string): Promise<ShareAttempt | undefined> {
  const attempt = await attemptOf(db, thread);
  if (!attempt || attempt.goal !== goal) return;
  const { id, names, due, failed } = attempt;
  return { id, names, due, failed };
}

export type ShareCommand = { action: "queue" } | { action: "commit" | "cancel"; id: string };
export type ShareOutcome = { pending: ShareAttempt } | { cancelled: true } | { shared: true } | { error: "conflict" };

/** All decisions about later readers and reopening a goal are made under the same reminder lock. */
export async function changeSharePeriod(tx: Database, goal: GoalRow, thread: string, names: string[] | null,
  memberIds: string[] | null, command?: ShareCommand): Promise<ShareOutcome | undefined> {
  const opens = goal.visibility !== "org" && (names === null || names.length > 0) &&
    !await tx.$count(chatParticipant, eq(chatParticipant.chatId, goal.chatId!));
  if (command) {
    const prior = await attemptOf(tx, thread);
    if (command.action === "cancel") {
      if (goal.board?.shareId === command.id) return { shared: true };
      if (prior?.id !== command.id || prior.goal !== goal.id) return { error: "conflict" };
      await tx.delete(chatStateCache).where(attemptKey(thread));
      return { cancelled: true };
    }
    if (command.action === "commit") {
      if (!opens || !prior || prior.failed || prior.now < prior.due || prior.id !== command.id || prior.goal !== goal.id ||
          JSON.stringify(prior.memberIds) !== JSON.stringify(memberIds)) return { error: "conflict" };
      await tx.delete(chatStateCache).where(attemptKey(thread));
      await beginGoalShare(tx, goal, thread, names, command.id);
      return;
    }
    if (prior && !prior.failed) return { error: "conflict" };
    if (!opens) return;
    const [{ now }] = await tx.execute<{ now: number }>(sql`SELECT ${nowMs} AS now`, "objects");
    const attempt: Attempt = { id: randomUUID(), goal: goal.id, due: now + 6000, names, memberIds };
    const value = JSON.stringify(attempt), expiresAt = sql`clock_timestamp() + interval '7 days'`;
    await tx.insert(chatStateCache).values({ keyPrefix: "web", cacheKey: "goal-share-pending:" + thread, value, expiresAt })
      .onConflictDoUpdate({ target: [chatStateCache.keyPrefix, chatStateCache.cacheKey], set: { value, expiresAt } });
    return { pending: { id: attempt.id, due: attempt.due, names, failed: false } };
  }
  // A previous boundary remains enforceable even if the feature flag has since been disabled.
  if (opens && goal.board?.shareId) await beginGoalShare(tx, goal, thread, names);
}

/** Under the reminder lock. Adding readers never moves the boundary. Every reopening starts a fresh period. */
export async function beginGoalShare(tx: Database, goal: GoalRow, threadId: string, names: string[] | null, id: string = randomUUID()) {
  const board = goal.board!;
  const summary = (text?: string | null) => text && !/\/api\/orgs\/|https?:|<!--/i.test(text) ? text.split("\n")[0]! : "";
  const share: GoalShare = {
    id, at: new Date().toISOString(), names,
    progress: summary(board.progress), done: board.plan.filter(item => item.done).length, total: board.plan.length,
    waiting: goal.status === "active" ? summary(board.approval || board.waitingFor) : "",
  };
  const value = JSON.stringify(share);
  // The thread suffix participates in member moves and deletion. The ordinary history TTL never applies here.
  await tx.insert(chatStateCache).values({ keyPrefix: "web", cacheKey: "goal-share:" + threadId, value })
    .onConflictDoUpdate({ target: [chatStateCache.keyPrefix, chatStateCache.cacheKey], set: { value, expiresAt: null } });
  await tx.update(reminder).set({ board: sql`jsonb_set(${reminder.board}, '{shareId}', to_jsonb(${share.id}::text))`,
    updatedAt: goal.updatedAt }).where(eq(reminder.id, goal.id));
}
