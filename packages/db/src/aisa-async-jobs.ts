import { sql, type SQL } from "drizzle-orm";
import { db as database, type Database } from "./client";
import { decimalRatio, readCreditMarkup } from "./credits";
import { creditBalanceSql } from "./credit-grants";
import * as tables from "./schema";

export type AisaAsyncReadCall = { tool: string; arguments: Record<string, unknown> };
export type AisaAsyncJob = typeof tables.aisaAsyncJob.$inferSelect;

/** A job that has not settled this long after its submission is closed as expired and reported for reconciliation. */
export const AISA_ASYNC_JOB_MAX_AGE_MS = 24 * 60 * 60_000;
/** Closed jobs are kept this long so a late repeat of a settled read stays a no-op. */
export const AISA_ASYNC_JOB_RETENTION_MS = 90 * 24 * 60 * 60_000;
/** The shortest gap between two background reads of one job. A background request must time out sooner. */
export const AISA_ASYNC_MIN_POLL_INTERVAL_MS = 60_000;

/**
 * The credits held by a team's unsettled jobs. Each hold is marked up and rounded on its own, the way its charge
 * will be, so the sum never drifts from what settlement can deduct.
 */
function pendingHoldSql(organizationId: string | SQL, markup: string) {
  const { numerator, denominator } = decimalRatio(markup);
  return sql`
    SELECT COALESCE(SUM(div("heldMicros"::numeric * ${numerator.toString()}::numeric + ${(denominator / BigInt(2)).toString()}::numeric, ${denominator.toString()}::numeric)), 0)
    FROM aisa_async_job WHERE "organizationId" = ${organizationId} AND status = 'pending'
  `;
}

export type AvailableCredits = { balance: bigint; held: bigint; available: bigint };

/**
 * A team's balance, the credits its unsettled jobs hold, and what is left to spend. Both come from one statement,
 * so a settlement that lands meanwhile is never seen as a deducted balance with its hold still in place.
 */
export async function readAvailableCredits(organizationId: string, db: Database = database, markup = readCreditMarkup()): Promise<AvailableCredits> {
  const [row] = await db.execute<{ balance: string; held: string }>(sql`
    SELECT
      (${creditBalanceSql(organizationId)}) AS balance,
      (${pendingHoldSql(organizationId, markup)})::text AS held
  `, "objects");
  const balance = BigInt(row!.balance);
  const held = BigInt(row!.held);
  const available = balance > held ? balance - held : BigInt(0);
  return { balance, held, available };
}

/**
 * Record a job for the team that submitted it. Only a submission creates a job: a later read or cancellation, by
 * this team or another, never creates one or changes its owner. Returns whether this call created the row.
 */
export async function recordAisaAsyncJob(input: {
  jobId: string;
  organizationId: string;
  anchorMessageId: string | null;
  heldMicros: bigint;
  readCall: AisaAsyncReadCall | null;
}, db: Database = database): Promise<boolean> {
  const { rowCount } = await db.insert(tables.aisaAsyncJob).values({
    ...input,
    status: "pending",
    nextPollAt: input.readCall ? sql`now() + (${AISA_ASYNC_MIN_POLL_INTERVAL_MS} * interval '1 millisecond')` : null,
  }).onConflictDoNothing();
  return rowCount === 1;
}

/** Lock a job for settlement. The caller's transaction holds the row until it commits. */
export async function lockAisaAsyncJob(tx: Database, jobId: string): Promise<AisaAsyncJob | null> {
  const [row] = await tx.execute<AisaAsyncJob>(sql`SELECT * FROM aisa_async_job WHERE "jobId" = ${jobId} FOR UPDATE`, "objects");
  return row ?? null;
}

/** Close a locked pending job with its final cost. Returns false when the job is no longer pending. */
export async function closeAisaAsyncJob(tx: Database, jobId: string, chargedMicros: bigint): Promise<boolean> {
  const rows = await tx.execute(sql`
    UPDATE aisa_async_job
    SET status = 'settled', "chargedMicros" = ${chargedMicros.toString()}::bigint, "closedAt" = now(), "readCall" = NULL, "nextPollAt" = NULL
    WHERE "jobId" = ${jobId} AND status = 'pending'
    RETURNING "jobId"
  `, "objects");
  return rows.length === 1;
}

export type ClaimedAisaAsyncJob = Pick<AisaAsyncJob, "jobId" | "organizationId" | "heldMicros" | "createdAt"> & { readCall: AisaAsyncReadCall };

/**
 * Take up to `limit` due jobs for one background read and push their next read back, so a concurrent or
 * overlapping run skips them. Reads come often at first and slow down as a job ages.
 */
export function claimDueAisaAsyncJobs(limit: number, db: Database = database): Promise<ClaimedAisaAsyncJob[]> {
  return db.execute<ClaimedAisaAsyncJob>(sql`
    UPDATE aisa_async_job job
    SET "nextPollAt" = now() + CASE
      WHEN now() - job."createdAt" < interval '10 minutes' THEN (${AISA_ASYNC_MIN_POLL_INTERVAL_MS} * interval '1 millisecond')
      WHEN now() - job."createdAt" < interval '1 hour' THEN interval '5 minutes'
      ELSE interval '30 minutes' END
    WHERE job."jobId" IN (
      SELECT "jobId" FROM aisa_async_job
      WHERE status = 'pending' AND "nextPollAt" <= now() AND "readCall" IS NOT NULL
      ORDER BY "nextPollAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED
    )
    RETURNING job."jobId", job."organizationId", job."heldMicros", job."createdAt", job."readCall"
  `, "objects");
}

export type ExpiredAisaAsyncJob = Pick<AisaAsyncJob, "jobId" | "organizationId" | "heldMicros"> & { hadReadCall: boolean };

/**
 * Close jobs that outlived the settlement window and release their holds. `polled` names jobs this run has just
 * read and found still pending: those close as soon as they are past the window. Any other job gets one more hour,
 * so a job with a read call is always read once more before it closes; a job without one can only wait.
 */
export function expireAisaAsyncJobs(polled: string[], db: Database = database): Promise<ExpiredAisaAsyncJob[]> {
  const polledIds = polled.length ? sql`job."jobId" IN (${sql.join(polled.map(id => sql`${id}`), sql`, `)})` : sql`false`;
  return db.execute<ExpiredAisaAsyncJob>(sql`
    WITH due AS (
      SELECT "jobId", "readCall" IS NOT NULL AS "hadReadCall" FROM aisa_async_job job
      WHERE status = 'pending' AND (
        (${polledIds} AND "createdAt" <= now() - (${AISA_ASYNC_JOB_MAX_AGE_MS} * interval '1 millisecond'))
        OR "createdAt" <= now() - (${AISA_ASYNC_JOB_MAX_AGE_MS} * interval '1 millisecond') - interval '1 hour'
      )
      ORDER BY "createdAt" LIMIT 500 FOR UPDATE SKIP LOCKED
    )
    UPDATE aisa_async_job job
    SET status = 'expired', "closedAt" = now(), "readCall" = NULL, "nextPollAt" = NULL
    FROM due WHERE job."jobId" = due."jobId" AND job.status = 'pending'
    RETURNING job."jobId", job."organizationId", job."heldMicros", due."hadReadCall"
  `, "objects");
}

/** Delete one batch of long-closed jobs. Returns how many rows went. */
export async function pruneAisaAsyncJobs(db: Database = database): Promise<number> {
  const rows = await db.execute(sql`
    DELETE FROM aisa_async_job WHERE "jobId" IN (
      SELECT "jobId" FROM aisa_async_job
      WHERE status <> 'pending' AND "closedAt" <= now() - (${AISA_ASYNC_JOB_RETENTION_MS} * interval '1 millisecond')
      LIMIT 500 FOR UPDATE SKIP LOCKED
    ) RETURNING "jobId"
  `, "objects");
  return rows.length;
}

/** The age in seconds of the longest-overdue background read, or null when none is overdue. */
export async function oldestOverdueAisaAsyncJobSeconds(db: Database = database): Promise<number | null> {
  const [row] = await db.execute<{ seconds: number | null }>(sql`
    SELECT EXTRACT(EPOCH FROM now() - MIN("nextPollAt"))::int AS seconds FROM aisa_async_job
    WHERE status = 'pending' AND "nextPollAt" <= now()
  `, "objects");
  return row?.seconds ?? null;
}
