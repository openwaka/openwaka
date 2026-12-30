import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";

import { db, transaction, type Database } from "./client";
import type { GoalRow } from "./goals";
import { activityItem, chatStateCache, member } from "./schema";

type NewItem = typeof activityItem.$inferInsert;
export type ApprovalOutcome = "approved" | "denied" | "expired" | "withdrawn";
export type QuestionOutcome = "answered" | "withdrawn";

// Opaque, and the same before and after the request is handled. What it stands for is checked again wherever it is used.
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const approvalItemId = (sessionId: string, interactionId: string) => hash("approval", sessionId, interactionId);
export const questionItemId = ({ id, board }: Pick<GoalRow, "id" | "board">) => hash("question", id, board?.waitingSince ?? "", board?.waitingFor ?? "");

/** What the member already did with the item stays. Only a real outcome replaces "dismissed", and nothing replaces a real one. */
async function keepOutcome(tx: Database, item: NewItem) {
  // The lock keeps the key to `member` valid until the end. Someone who left has no history to add to.
  const [found] = await tx.select({ id: member.id }).from(member)
    .where(and(eq(member.organizationId, item.organizationId), eq(member.userId, item.userId))).for("key share");
  if (!found) return;
  await tx.insert(activityItem).values(item).onConflictDoUpdate({
    target: activityItem.id, set: { outcome: item.outcome, at: item.at },
    setWhere: or(isNull(activityItem.outcome), eq(activityItem.outcome, "dismissed")),
  });
}

/** An item that leaves without an outcome is not on the page any more, so what is kept about having opened it goes too. */
const dropOpened = (tx: Database, id: string) => tx.delete(activityItem).where(and(eq(activityItem.id, id), isNull(activityItem.outcome)));

/**
 * Takes an approval card off the waiting ones and keeps how it ended, both or neither. A null outcome is one nobody knows:
 * the card goes without an entry, because a wrong one would be worse. An answer given in words can come after that: the
 * buttons stopped working before the request did, or Waka asked again and took the words as the answer. It replaces
 * "expired" and "withdrawn".
 */
export async function settleWaitingApproval(sessionId: string, interactionId: string, outcome: ApprovalOutcome | null, at = new Date(), tx?: Database): Promise<void> {
  if (!tx) return transaction(tx => settleWaitingApproval(sessionId, interactionId, outcome, at, tx));
  const [row] = await tx.delete(chatStateCache).where(and(eq(chatStateCache.keyPrefix, "openwaka:waiting-approval"),
    eq(chatStateCache.cacheKey, sessionId + "/" + interactionId))).returning({ value: chatStateCache.value });
  if (!row && (outcome === "approved" || outcome === "denied")) {
    await tx.update(activityItem).set({ outcome, at }).where(and(eq(activityItem.id, approvalItemId(sessionId, interactionId)), inArray(activityItem.outcome, ["expired", "withdrawn"])));
  }
  if (row && !outcome) await dropOpened(tx, approvalItemId(sessionId, interactionId));
  if (!row || !outcome) return;
  const { orgId, userId, title, channel, room, url } = JSON.parse(row.value) as
    { orgId: string; userId: string } & Pick<NewItem, "title" | "room" | "url"> & { channel: NewItem["channel"] | "email" };
  await keepOutcome(tx, { id: approvalItemId(sessionId, interactionId), organizationId: orgId, userId, kind: "approval", title, channel: channel === "email" ? "web" : channel, room, url, outcome, at });
}

/**
 * Keeps how the question on this board ended, null when that is not known. Call with the goal as it was, in the
 * transaction that takes the question off.
 */
export async function settleGoalQuestion(tx: Database, goal: GoalRow, outcome: QuestionOutcome | null) {
  if (!goal.board?.waitingFor || !goal.createdByUserId) return;
  if (!outcome) return void await dropOpened(tx, questionItemId(goal));
  await keepOutcome(tx, { id: questionItemId(goal), organizationId: goal.organizationId, userId: goal.createdByUserId, kind: "question",
    title: goal.board.waitingFor, reminderId: goal.id, outcome, at: new Date() });
}

/** The page looks back 12 months. */
export function activitySince(now = new Date()) {
  const since = new Date(now);
  since.setUTCMonth(since.getUTCMonth() - 12);
  return since;
}

/** Removes what the page no longer shows. Opening or removing an old item does not keep it longer. */
export async function pruneActivityItems(now = new Date()): Promise<number> {
  // Before this table, runs were dismissed here for 8 days. The migration copied them.
  await db.delete(chatStateCache).where(and(eq(chatStateCache.keyPrefix, "openwaka:activity-dismissed"), lt(chatStateCache.expiresAt, now)));
  const last = sql`COALESCE(${activityItem.at}, ${activityItem.seenAt}, ${activityItem.removedAt})`;
  return (await db.delete(activityItem).where(sql`${last} < ${activitySince(now).toISOString()}::timestamp`)).rowCount ?? 0;
}
