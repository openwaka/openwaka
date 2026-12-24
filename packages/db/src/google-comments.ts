import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";

import { openChannelSecret, sealChannelSecret } from "./channel-secret";
import { db, transaction, type Database } from "./client";
import { connectionAccountStatus } from "./connector";
import { chatStateCache as cache, connection, eventHandler as handler, eventHandlerRun as run, eventSource as source, member, organization, user } from "./schema";

/**
 * Requests written in comments on Google files. The switch on a member's own Google Drive account is an `app` event
 * source with this trigger ID and one handler. Waka polls Drive itself, so the source has no provider subscription.
 */
export const GOOGLE_COMMENTS = "waka.google_comments";
export const GOOGLE_COMMENTS_SERVICE = "googledrive";

const POLL = "google-comments-poll", CLAIM = "google-comment", JOB = "google-comment-run", HELD = "google-comment-held";
/** Expired rows of these prefixes are deleted with the other event rows. */
export const GOOGLE_COMMENT_PREFIXES = [CLAIM, JOB];
const LEASE_MS = 5 * 60_000, KEEP_MS = 48 * 3_600_000;
/** How long a comment waits for an approval in web chat. */
export const GOOGLE_COMMENT_HOLD_MS = 24 * 3_600_000;

/** Of these accounts, the ones whose current owner has the switch on. */
export async function googleCommentAccounts(connectionIds: string[]) {
  if (!connectionIds.length) return new Set<string>();
  const rows = await db.select({ id: connection.id }).from(source).innerJoin(connection, and(
    eq(connection.id, source.connectionId), eq(connection.ownerMemberId, source.ownerMemberId),
  )).where(and(eq(source.appTriggerId, GOOGLE_COMMENTS), eq(source.status, "active"), inArray(connection.id, connectionIds)));
  return new Set(rows.map(row => row.id));
}

type Switch = { organizationId: string; userId: string; connectionId: string; enabled: boolean; connectedAccountId?: string | null };

/** Only the owner of a personal account can switch it. Turning it on again starts from now. Null when the account does not allow it. */
export async function setGoogleComments({ organizationId, userId, connectionId, enabled, connectedAccountId }: Switch) {
  return transaction(async tx => {
    // Account changes take the same lock.
    const [account] = await tx.select().from(connection).where(and(
      eq(connection.id, connectionId), eq(connection.organizationId, organizationId), eq(connection.provider, GOOGLE_COMMENTS_SERVICE),
    )).for("update");
    const owner = account?.ownerMemberId && await tx.query.member.findFirst({
      where: { id: account.ownerMemberId, organizationId, userId }, columns: { id: true },
    });
    if (!owner || (connectedAccountId !== undefined && account.connectedAccountId !== connectedAccountId)) return null;
    const mine = and(eq(source.connectionId, connectionId), eq(source.appTriggerId, GOOGLE_COMMENTS));
    if (!enabled) return { changed: Boolean((await tx.delete(source).where(mine)).rowCount) };
    if (connectionAccountStatus(account, new Date()) !== "active") return null;
    if ((await tx.select({ id: source.id }).from(source).where(and(mine, eq(source.ownerMemberId, owner.id)))).length) return { changed: false };
    // Left by an earlier owner of the account.
    await tx.delete(source).where(mine);
    const createdAt = new Date();
    const [created] = await tx.insert(source).values({
      organizationId, kind: "app", name: "Google comments", createdByUserId: userId, ownerMemberId: owner.id,
      connectionId, appTriggerId: GOOGLE_COMMENTS, appTriggerConfig: {}, createdAt,
    }).returning({ id: source.id });
    await tx.insert(handler).values({
      organizationId, sourceId: created!.id, title: "Google comments", instruction: "Answer the request in the comment.",
      visibility: "personal", createdByUserId: userId, createdAt,
    });
    return { changed: true };
  });
}

const live = and(
  eq(source.appTriggerId, GOOGLE_COMMENTS), eq(source.status, "active"),
  eq(connection.status, "active"), isNotNull(connection.connectedAccountId), isNotNull(connection.providerConfigId),
);

function readable(tx: Database) {
  return tx.select({
    sourceId: source.id, handlerId: handler.id, organizationId: source.organizationId, since: source.createdAt,
    memberId: member.id, userId: member.userId, locale: user.locale, wakaName: organization.wakaName, account: connection,
  }).from(source)
    .innerJoin(handler, eq(handler.sourceId, source.id))
    // The switch belongs to the owner who turned it on. It does nothing while the team or someone else has the account.
    .innerJoin(connection, and(eq(connection.id, source.connectionId), eq(connection.ownerMemberId, source.ownerMemberId)))
    .innerJoin(member, eq(member.id, source.ownerMemberId))
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, source.organizationId));
}

export type GoogleCommentSource = Awaited<ReturnType<typeof readable>>[number];

/** Lease the accounts whose next check is due, so two overlapping ticks never check the same one. */
export async function claimGoogleCommentPolls(now: Date, limit = 50): Promise<(GoogleCommentSource & { lastWide: number })[]> {
  const rows = await readable(db).leftJoin(cache, and(eq(cache.keyPrefix, POLL), eq(cache.cacheKey, source.id)))
    .where(and(live, or(isNull(cache.expiresAt), lte(cache.expiresAt, now)))).orderBy(sql`${cache.expiresAt} NULLS FIRST`, asc(source.id)).limit(limit);
  const expiresAt = new Date(now.getTime() + LEASE_MS);
  const claimed = await Promise.all(rows.map(async row => {
    const [lease] = await db.insert(cache).values({ keyPrefix: POLL, cacheKey: row.sourceId, value: "0", expiresAt }).onConflictDoUpdate({
      target: [cache.keyPrefix, cache.cacheKey], set: { expiresAt }, setWhere: lte(cache.expiresAt, now),
    }).returning({ value: cache.value });
    return lease ? [{ ...row, lastWide: Number(lease.value) || 0 }] : [];
  }));
  return claimed.flat();
}

export async function scheduleGoogleCommentPoll(sourceId: string, next: Date, lastWide: number) {
  await db.update(cache).set({ expiresAt: next, value: String(lastWide) }).where(and(eq(cache.keyPrefix, POLL), eq(cache.cacheKey, sourceId)));
}

/** The source of a run, while the switch is on and the account still belongs to the person who asked. */
export async function googleCommentSource(sourceId: string) {
  const [row] = await readable(db).where(and(live, eq(source.id, sourceId)));
  return row ?? null;
}

/**
 * False when this message was already taken, also through another connection of the same Google account. A claim is never
 * released, so an interrupted request is not run twice.
 */
export async function claimGoogleComment(fileId: string, messageId: string) {
  const [claimed] = await db.insert(cache).values({
    keyPrefix: CLAIM, cacheKey: createHash("sha256").update(JSON.stringify([fileId, messageId])).digest("hex"),
    value: "1", expiresAt: new Date(Date.now() + KEEP_MS),
  }).onConflictDoNothing().returning({ key: cache.cacheKey });
  return Boolean(claimed);
}

export type GoogleCommentJob = {
  sourceId: string; fileId: string; commentId: string; replyId: string; fileName: string; fileType: string; link: string | null;
  startedAt: number;
};

export async function saveGoogleCommentJob(runId: string, job: GoogleCommentJob) {
  await db.insert(cache).values({ keyPrefix: JOB, cacheKey: runId, value: sealChannelSecret(JSON.stringify(job)), expiresAt: new Date(Date.now() + KEEP_MS) });
}

const openJob = (value: string) => JSON.parse(openChannelSecret(value)) as GoogleCommentJob;

/** The run waits for an approval, so its job outlives the run's time limit. Null when its reply was already written. */
export async function holdGoogleCommentJob(runId: string) {
  const [row] = await db.update(cache).set({ keyPrefix: HELD, expiresAt: new Date(Date.now() + GOOGLE_COMMENT_HOLD_MS) })
    .where(and(inArray(cache.keyPrefix, [JOB, HELD]), eq(cache.cacheKey, runId))).returning({ value: cache.value });
  return row ? openJob(row.value) : null;
}

/** Whoever takes the job writes its reply. `held` means that its card is in web chat. */
export async function takeGoogleCommentJob(runId: string) {
  const [row] = await db.delete(cache).where(and(inArray(cache.keyPrefix, [JOB, HELD]), eq(cache.cacheKey, runId))).returning({ value: cache.value, prefix: cache.keyPrefix });
  return row ? { job: openJob(row.value), held: row.prefix === HELD } : null;
}

/** Jobs whose run ended, or timed out, without writing a reply, and those nobody approved in time. */
export async function takeAbandonedGoogleCommentJobs(now: Date) {
  const active = db.select({ id: run.id }).from(run).where(and(eq(run.id, cache.cacheKey), inArray(run.status, ["queued", "running"])));
  const rows = await db.delete(cache).where(or(
    and(eq(cache.keyPrefix, JOB), lt(cache.updatedAt, new Date(now.getTime() - 5 * 60_000)), sql`NOT EXISTS (${active})`),
    and(eq(cache.keyPrefix, HELD), lte(cache.expiresAt, now)),
  )).returning({ value: cache.value, prefix: cache.keyPrefix, runId: cache.cacheKey });
  return rows.map(row => ({ runId: row.runId, held: row.prefix === HELD, job: openJob(row.value) }));
}

const draftPrefix = "openwaka:google-comment-draft";
export type GoogleCommentDraft = { userId: string; organizationId: string; job: GoogleCommentJob; text: string };
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export async function saveGoogleCommentDraft(draft: GoogleCommentDraft) {
  const token = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  await db.delete(cache).where(and(eq(cache.keyPrefix, draftPrefix), lt(cache.expiresAt, new Date())));
  await db.insert(cache).values({ keyPrefix: draftPrefix, cacheKey: digest(token), value: sealChannelSecret(JSON.stringify(draft)), expiresAt: new Date(Date.now() + 24 * 3_600_000) });
  return token;
}

/** Only the person who asked can read or take their draft. Taking it is final: a write that fails is not repeated. */
export async function googleCommentDraft(token: string, userId: string, take = false): Promise<GoogleCommentDraft | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const where = and(eq(cache.keyPrefix, draftPrefix), eq(cache.cacheKey, digest(token)));
  const [row] = await db.select({ value: cache.value, expiresAt: cache.expiresAt }).from(cache).where(where);
  if (!row?.expiresAt || row.expiresAt <= new Date()) return null;
  const draft = JSON.parse(openChannelSecret(row.value)) as GoogleCommentDraft;
  if (draft.userId !== userId) return null;
  return !take || (await db.delete(cache).where(where)).rowCount === 1 ? draft : null;
}
