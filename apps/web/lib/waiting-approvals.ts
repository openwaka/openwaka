import { db, writeTaskSessionState, settleWaitingApproval, tables, type ApprovalOutcome, type Database } from "@waka/db";
import { and, eq, isNull, lte, sql } from "drizzle-orm";

import type { ActivityChannel } from "./activity";

const cache = tables.chatStateCache;
const item = tables.activityItem;
const PREFIX = "openwaka:waiting-approval";
const waiting = eq(cache.keyPrefix, PREFIX);
// PostgreSQL may test the value of any row before the prefix, and other prefixes do not all hold JSON.
const field = (name: "orgId" | "userId" | "url" | "channel") => sql`CASE WHEN ${cache.keyPrefix} = ${PREFIX} THEN ${cache.value}::jsonb ->> ${name} END`;
// The history table accepts web approvals. Email approvals have a dedicated console path.
export const approvalChannel = (channel: typeof item.channel | ReturnType<typeof sql>, url: typeof item.url | ReturnType<typeof sql>) =>
  sql<ActivityChannel | null>`CASE WHEN ${channel} = 'web' AND ${url} LIKE '/approvals/%' THEN 'email' ELSE ${channel} END`;
const keyOf = (sessionId: string, interactionId: string) => sessionId + "/" + interactionId;

/**
 * The preview of a message for an external Slack channel is a card without a session request. It waits as long as its
 * draft is stored, so the draft's row answers whether it is open.
 */
export const SLACK_REVIEW_SESSION = "slack-review";
const reviewOpen = sql`(${cache.value}::jsonb ->> 'sessionId' <> ${SLACK_REVIEW_SESSION} OR EXISTS (
  SELECT 1 FROM chat_state_cache draft WHERE draft.key_prefix = 'openwaka:slack-review:' || (${cache.value}::jsonb ->> 'orgId')
    AND draft.cache_key = ${cache.value}::jsonb ->> 'interactionId' AND draft.expires_at > now()))`;

/** One posted card. Only `userId` may answer it. `run`: the scheduled run that asks, which is then not listed a second time. */
export type WaitingApproval = {
  orgId: string; userId: string; sessionId: string; interactionId: string;
  channel: ActivityChannel; title: string; at: string;
  direct: boolean; room: string | null; url: string | null; run?: string;
};

export async function saveWaitingApproval(card: WaitingApproval, expiresAt?: Date, webThreadId?: unknown) {
  // A date in the past makes the next sweep check the card, in case it was answered before this row existed.
  await writeTaskSessionState(webThreadId, card.sessionId, tx => tx.insert(cache).values({
    keyPrefix: PREFIX, cacheKey: keyOf(card.sessionId, card.interactionId), value: JSON.stringify(card), expiresAt, updatedAt: new Date(0),
  }).onConflictDoNothing());
}

/** The session is over. `outcomeOf` says how each card that still waits ended. Without it they leave no history. */
export async function removeSessionApprovals(sessionId: string, outcomeOf: (interactionId: string) => ApprovalOutcome | null = () => null) {
  const rows = await db.select({ key: cache.cacheKey }).from(cache).where(and(waiting, sql`starts_with(${cache.cacheKey}, ${sessionId + "/"})`));
  for (const { key } of rows) {
    const id = key.slice(sessionId.length + 1);
    await settleWaitingApproval(sessionId, id, outcomeOf(id));
  }
}

/**
 * For a deleted team, account or conversation at `url`, a member who left a team, or a chat app the team disconnected. Returns
 * the sessions of the private chats that waited. A web card counts only outside goals, because it can wait in a colleague's.
 */
export async function clearWaitingApprovals(
  of: { orgId: string } | { userId: string } | { orgId: string; userId: string; url?: string } | { orgId: string; channel: ActivityChannel },
  database: Pick<Database, "delete"> = db,
): Promise<string[]> {
  const fields = Object.entries(of) as [Parameters<typeof field>[0], string][];
  const cleared = await database.delete(cache).where(and(waiting, ...fields.map(([name, value]) => eq(field(name), value)))).returning({ value: cache.value });
  // Their owner is still here, and could no longer see or remove what is kept about a card they opened.
  if ("channel" in of) await database.delete(item).where(and(eq(item.organizationId, of.orgId), eq(item.kind, "approval"),
    eq(approvalChannel(item.channel, item.url), of.channel), isNull(item.outcome)));
  // What was asked there goes with the conversation, also once it was handled.
  if ("url" in of && of.url) await database.delete(item).where(and(eq(item.organizationId, of.orgId), eq(item.userId, of.userId), eq(item.url, of.url)));
  return cleared.map((row) => JSON.parse(row.value) as WaitingApproval)
    .filter((card) => card.direct && !card.run && card.sessionId !== SLACK_REVIEW_SESSION && (card.channel !== "web" || card.url?.startsWith("/chat")))
    .map((card) => card.sessionId);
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
 * Settles expired cards and cards whose request ended without the hook seeing it. `endingOf` reads the session: undefined
 * while the request is open, null when it ended nobody knows how. When it fails the card stays, since hiding one that still
 * works is worse than showing one too long.
 */
export async function sweepWaitingApprovals(endingOf: (card: WaitingApproval) => Promise<ApprovalOutcome | null | undefined>, everyMs = 10 * 60_000, limit = 25) {
  const expired = await db.select({ value: cache.value, at: cache.expiresAt }).from(cache).where(and(waiting, lte(cache.expiresAt, new Date())))
    .orderBy(cache.expiresAt).limit(200);
  for (const { value, at } of expired) {
    const { sessionId, interactionId } = JSON.parse(value) as WaitingApproval;
    // Whatever ends a preview settles its card too. One that is left was answered before the card was saved.
    await settleWaitingApproval(sessionId, interactionId, sessionId === SLACK_REVIEW_SESSION ? null : "expired", at!)
      .catch(() => console.warn("A waiting approval could not be settled"));
  }
  // Each check reads a whole session. The longer a card has waited, the less often it is checked.
  const age = sql`CASE WHEN ${waiting} THEN now() - (${cache.value}::jsonb ->> 'at')::timestamptz END`;
  const due = await db.select().from(cache).where(and(waiting, lte(cache.updatedAt, new Date(Date.now() - everyMs)),
    sql`${cache.updatedAt} <= now() - ${age} / 10`))
    .orderBy(cache.updatedAt).limit(limit);
  await Promise.all(due.map(async row => {
    const card = JSON.parse(row.value) as WaitingApproval;
    // A preview expires with its draft. An answered one is already hidden.
    const ending = card.sessionId === SLACK_REVIEW_SESSION ? undefined : await endingOf(card).catch(() => undefined);
    if (ending === undefined) await db.update(cache).set({ updatedAt: new Date() }).where(and(waiting, eq(cache.cacheKey, row.cacheKey)));
    else await settleWaitingApproval(card.sessionId, card.interactionId, ending);
  }));
}
