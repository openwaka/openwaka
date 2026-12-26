import { db, tables, type Database } from "@waka/db";
import { and, eq, lte, sql } from "drizzle-orm";

import type { ActivityChannel } from "./activity";

const cache = tables.chatStateCache;
const PREFIX = "openwaka:waiting-approval";
const waiting = eq(cache.keyPrefix, PREFIX);
// PostgreSQL may test the value of any row before the prefix, and other prefixes do not all hold JSON.
const field = (name: "orgId" | "userId" | "channel") => sql`CASE WHEN ${cache.keyPrefix} = ${PREFIX} THEN ${cache.value}::jsonb ->> ${name} END`;
const keyOf = (sessionId: string, interactionId: string) => sessionId + "/" + interactionId;

/**
 * The preview of a message for an external Slack channel is a card without a session request. It waits as long as its
 * draft is stored, so the draft's row answers whether it is open.
 */
export const SLACK_REVIEW_SESSION = "slack-review";
const reviewOpen = sql`(${cache.value}::jsonb ->> 'sessionId' <> ${SLACK_REVIEW_SESSION} OR EXISTS (
  SELECT 1 FROM chat_state_cache draft WHERE draft.key_prefix = 'openwaka:slack-review:' || (${cache.value}::jsonb ->> 'orgId')
    AND draft.cache_key = ${cache.value}::jsonb ->> 'interactionId' AND draft.expires_at > now()))`;

/** One posted card. Only `userId` may answer it. */
export type WaitingApproval = {
  orgId: string; userId: string; sessionId: string; interactionId: string;
  channel: ActivityChannel; title: string; at: string;
  direct: boolean; room: string | null; url: string | null;
};

export async function saveWaitingApproval(card: WaitingApproval, expiresAt?: Date) {
  // A date in the past makes the next sweep check the card, in case it was answered before this row existed.
  await db.insert(cache).values({
    keyPrefix: PREFIX, cacheKey: keyOf(card.sessionId, card.interactionId), value: JSON.stringify(card), expiresAt, updatedAt: new Date(0),
  }).onConflictDoNothing();
}

export async function removeWaitingApproval(sessionId: string, interactionId: string) {
  await db.delete(cache).where(and(waiting, eq(cache.cacheKey, keyOf(sessionId, interactionId))));
}

export async function removeSessionApprovals(sessionId: string) {
  await db.delete(cache).where(and(waiting, sql`starts_with(${cache.cacheKey}, ${sessionId + "/"})`));
}

/** For a deleted team or account, a member who left a team, or a chat app the team disconnected. */
export async function clearWaitingApprovals(
  { orgId, userId, channel }: { orgId: string; userId?: string; channel?: ActivityChannel } | { orgId?: undefined; userId: string; channel?: undefined },
  database: Pick<Database, "delete"> = db,
) {
  await database.delete(cache).where(and(waiting, orgId === undefined ? undefined : eq(field("orgId"), orgId),
    userId === undefined ? undefined : eq(field("userId"), userId), channel === undefined ? undefined : eq(field("channel"), channel)));
}

/** The member's own open cards, newest first. */
export async function listWaitingApprovals(orgId: string, userId: string): Promise<WaitingApproval[]> {
  const rows = await db.select({ value: cache.value }).from(cache).where(and(waiting, eq(field("orgId"), orgId), eq(field("userId"), userId),
    sql`(${cache.expiresAt} IS NULL OR ${cache.expiresAt} > now())`, sql`CASE WHEN ${waiting} THEN ${reviewOpen} END`));
  return rows.map(row => JSON.parse(row.value) as WaitingApproval).sort((a, b) => b.at.localeCompare(a.at));
}

/** The link to one open card, for someone in the same chat who has to wait for it. */
export async function waitingApprovalUrl(sessionId: string, interactionId: string) {
  const [row] = await db.select({ value: cache.value }).from(cache).where(and(waiting, eq(cache.cacheKey, keyOf(sessionId, interactionId))));
  return row ? (JSON.parse(row.value) as WaitingApproval).url : null;
}

/**
 * Removes expired cards and cards whose request ended without the hook seeing it. `isOpen` reads the session; when it
 * fails the card stays, since hiding one that still works is worse than showing one too long.
 */
export async function sweepWaitingApprovals(isOpen: (card: WaitingApproval) => Promise<boolean>, everyMs = 10 * 60_000, limit = 25) {
  await db.delete(cache).where(and(waiting, lte(cache.expiresAt, new Date())));
  // Each check reads a whole session. The longer a card has waited, the less often it is checked.
  const age = sql`CASE WHEN ${waiting} THEN now() - (${cache.value}::jsonb ->> 'at')::timestamptz END`;
  const due = await db.select().from(cache).where(and(waiting, lte(cache.updatedAt, new Date(Date.now() - everyMs)),
    sql`${cache.updatedAt} <= now() - ${age} / 10`))
    .orderBy(cache.updatedAt).limit(limit);
  await Promise.all(due.map(async row => {
    const card = JSON.parse(row.value) as WaitingApproval;
    // A preview expires with its draft. An answered one is already hidden.
    const open = card.sessionId === SLACK_REVIEW_SESSION || await isOpen(card).catch(() => true);
    const match = and(waiting, eq(cache.cacheKey, row.cacheKey));
    if (open) await db.update(cache).set({ updatedAt: new Date() }).where(match);
    else await db.delete(cache).where(match);
  }));
}
