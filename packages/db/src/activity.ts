import { createHash } from "node:crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";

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

/**
 * Takes an approval card off the waiting ones and keeps how it ended, both or neither. A null outcome is one nobody knows:
 * the card goes without an entry, because a wrong one would be worse. The buttons of a card can stop working before its
 * request does, so an answer given in words after that replaces "expired".
 */
export async function settleWaitingApproval(sessionId: string, interactionId: string, outcome: ApprovalOutcome | null, at = new Date(), tx?: Database): Promise<void> {
  if (!tx) return transaction(tx => settleWaitingApproval(sessionId, interactionId, outcome, at, tx));
  const [row] = await tx.delete(chatStateCache).where(and(eq(chatStateCache.keyPrefix, "openwaka:waiting-approval"),
    eq(chatStateCache.cacheKey, sessionId + "/" + interactionId))).returning({ value: chatStateCache.value });
  if (!row && (outcome === "approved" || outcome === "denied")) {
    await tx.update(activityItem).set({ outcome, at }).where(and(eq(activityItem.id, approvalItemId(sessionId, interactionId)), eq(activityItem.outcome, "expired")));
  }
  if (!row || !outcome) return;
  const { orgId, userId, title, channel, room, url } = JSON.parse(row.value) as
    { orgId: string; userId: string } & Pick<NewItem, "title" | "channel" | "room" | "url">;
  await keepOutcome(tx, { id: approvalItemId(sessionId, interactionId), organizationId: orgId, userId, kind: "approval", title, channel, room, url, outcome, at });
}

/** Keeps how the question on this board ended. Call with the goal as it was, in the transaction that takes the question off. */
export async function settleGoalQuestion(tx: Database, goal: GoalRow, outcome: QuestionOutcome) {
  if (!goal.board?.waitingFor || !goal.createdByUserId) return;
  await keepOutcome(tx, { id: questionItemId(goal), organizationId: goal.organizationId, userId: goal.createdByUserId, kind: "question",
    title: goal.board.waitingFor, reminderId: goal.id, outcome, at: new Date() });
}

/** The page looks back 12 months. */
export function activitySince(now = new Date()) {
  const since = new Date(now);
  since.setUTCMonth(since.getUTCMonth() - 12);
  return since;
}

/** Removes what the page no longer shows. */
export async function pruneActivityItems(now = new Date()): Promise<number> {
  const last = sql`GREATEST(${activityItem.at}, ${activityItem.seenAt}, ${activityItem.removedAt})`;
  return (await db.delete(activityItem).where(sql`${last} < ${activitySince(now).toISOString()}::timestamp`)).rowCount ?? 0;
}
