import { db, starterClaimHashes, tables, type Database } from "@waka/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { applicationRequired, earlyAccessGateSince, earlyAccessSince } from "../early-access-config";

const EARLY_ACCESS_GRANT_MICROS = BigInt(200_000_000);
const EARLY_ACCESS_PENDING_RETENTION_DAYS = 90;
export const EARLY_ACCESS_UNUSED_RETENTION_DAYS = 365;

export function earlyAccessExpiresAt(application: { reviewedAt: Date | null }): Date | null {
  return application.reviewedAt ? new Date(application.reviewedAt.getTime() + EARLY_ACCESS_UNUSED_RETENTION_DAYS * 86_400_000) : null;
}

export function earlyAccessExpired(application: { reviewedAt: Date | null; claimedAt: Date | null }, now = new Date()): boolean {
  if (application.claimedAt) return false;
  const expiresAt = earlyAccessExpiresAt(application);
  return !expiresAt || expiresAt <= now;
}

/** Shared by the operator API and cleanup so a decline starts its own retention clock. */
export function earlyAccessDeletesAt() {
  const table = tables.earlyAccessApplication;
  return sql<Date | null>`CASE WHEN ${table.status} = 'pending' THEN ${table.createdAt}
    WHEN ${table.status} = 'declined' THEN ${table.reviewedAt} END
    + ${EARLY_ACCESS_PENDING_RETENTION_DAYS} * interval '1 day'`;
}

/** An unused application whose time is up counts as gone: cleanup deletes it and a new submission replaces it. */
export function earlyAccessRetentionOver(now: Date) {
  const table = tables.earlyAccessApplication;
  return sql`(${table.claimedAt} IS NULL AND (${earlyAccessDeletesAt()} <= ${now}
    OR (${table.status} = 'approved' AND ${table.reviewedAt} <= ${now}::timestamptz - ${EARLY_ACCESS_UNUSED_RETENTION_DAYS} * interval '1 day')))`;
}

export async function pruneEarlyAccessApplications(now = new Date()) {
  const { rows } = await db.execute<{ count: number }>(sql`
    WITH removed AS (DELETE FROM early_access_application WHERE ${earlyAccessRetentionOver(now)} RETURNING id)
    SELECT count(*)::int AS count FROM removed
  `);
  return rows[0].count;
}

/** Shared by admission previews and the locked creation path. Membership never needs an application. */
export async function hasEarlyAccess(
  user: { email: string; emailVerified: boolean; createdAt: Date }, database: Database = db, lock = false,
): Promise<boolean> {
  const gate = earlyAccessGateSince();
  if (!gate || !applicationRequired() || user.createdAt < gate) return true;
  if (!user.emailVerified) return false;
  const query = database.select().from(tables.earlyAccessApplication).where(and(
    eq(tables.earlyAccessApplication.email, user.email.toLowerCase()),
    eq(tables.earlyAccessApplication.status, "approved"),
  ));
  const [approved] = await (lock ? query.for("update") : query);
  return !!approved && !earlyAccessExpired(approved);
}

/** Creation locks the approval until team, grant and claim commit. Previews never lock it. */
export async function unusedEarlyAccessApproval(
  database: Database, user: { email: string; emailVerified: boolean; createdAt: Date }, lock = false,
) {
  const since = earlyAccessSince();
  if (!since || user.createdAt < since || !user.emailVerified) return null;
  const query = database.select().from(tables.earlyAccessApplication).where(and(
    eq(tables.earlyAccessApplication.email, user.email.toLowerCase()),
    eq(tables.earlyAccessApplication.status, "approved"),
    isNull(tables.earlyAccessApplication.claimedAt),
  ));
  const [application] = await (lock ? query.for("update") : query);
  return application && !earlyAccessExpired(application) ? application : null;
}

/** Called after the team exists, inside the same auth transaction, before partner attribution. */
export async function grantEarlyAccess(database: Database, userId: string, organizationId: string, applicationId: string): Promise<boolean> {
  if (!earlyAccessSince()) return false;
  const user = await database.query.user.findFirst({ where: { id: userId } });
  if (!user) return false;
  const application = await unusedEarlyAccessApproval(database, user, true);
  if (!application || application.id !== applicationId) return false;
  await database.insert(tables.creditGrant).values({
    organizationId, source: "early_access", amountMicros: EARLY_ACCESS_GRANT_MICROS,
    remainingMicros: EARLY_ACCESS_GRANT_MICROS,
  });
  const accounts = await database.select({ providerId: tables.account.providerId, accountId: tables.account.accountId })
    .from(tables.account).where(eq(tables.account.userId, userId));
  const { primaryHashes } = starterClaimHashes({ email: user.email, emailVerified: true, accounts });
  if (primaryHashes.length) await database.insert(tables.starterCreditClaim)
    .values(primaryHashes.map(identityHash => ({ identityHash }))).onConflictDoNothing();
  const now = new Date();
  await database.update(tables.earlyAccessApplication).set({ claimedAt: now, claimedUserId: userId, organizationId })
    .where(eq(tables.earlyAccessApplication.id, application.id));
  return true;
}
