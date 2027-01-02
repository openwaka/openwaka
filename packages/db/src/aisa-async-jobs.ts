import { and, eq, sql, type SQL } from "drizzle-orm";
import { db as database, type Database } from "./client";
import { decimalRatio, readCreditMarkup } from "./credits";
import { creditBalanceSql } from "./credit-grants";
import * as tables from "./schema";

export type AisaAsyncReadCall = { tool: string; arguments: Record<string, unknown> };
export type AisaAsyncJob = typeof tables.aisaAsyncJob.$inferSelect;

/** A job that has not settled this long after its submission is closed as expired and reported for reconciliation. */
const AISA_ASYNC_JOB_MAX_AGE_MS = 24 * 60 * 60_000;
/** A social post closes this long after it was due. */
const SOCIAL_POST_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Closed jobs are kept this long so a late repeat of a settled read stays a no-op. */
const AISA_ASYNC_JOB_RETENTION_MS = 90 * 24 * 60 * 60_000;
/** The shortest gap between two background reads of one job. A background request must time out sooner. */
export const AISA_ASYNC_MIN_POLL_INTERVAL_MS = 60_000;

/**
 * A social post is a job too: its job id is the post id, and its `readCall` keeps the time the post is due. Reads and
 * the deadline count from that time. A value that is not a time counts as due at the submission.
 */
const isSocialPost = sql`starts_with(job."jobId", 'pst_')`;
const socialPostDue = sql`CASE WHEN job."readCall"->'arguments'->>'dueAt' ~ '^[0-9]{4}-' AND pg_input_is_valid(job."readCall"->'arguments'->>'dueAt', 'timestamptz')
  THEN (job."readCall"->'arguments'->>'dueAt')::timestamptz ELSE job."createdAt" END`;

/** What a post's row stores about when it is due, with the first read a minute after that. */
function socialPostSchedule(dueAt: Date) {
  return {
    readCall: { tool: "social.posts.get", arguments: { dueAt: dueAt.toISOString() } },
    nextPollAt: sql`GREATEST(now(), ${dueAt.toISOString()}::timestamptz) + (${AISA_ASYNC_MIN_POLL_INTERVAL_MS} * interval '1 millisecond')`,
  };
}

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

export const aisaHoldPrefix = (organizationId: string) => "aisa-credit-hold:" + organizationId;

/**
 * Read the balance and both kinds of reservation in one snapshot. Job amounts still need markup.
 * Temporary quotes already include it. Replacing a quote excludes only that call's current reservation.
 */
export async function readCreditCommitments(organizationId: string, db: Database, markup: string, replacing?: string) {
  const [row] = await db.execute<{ balance: string; jobs: string; calls: string }>(sql`
    SELECT
      (${creditBalanceSql(organizationId)}) AS balance,
      (${pendingHoldSql(organizationId, markup)})::text AS jobs,
      (SELECT COALESCE(SUM(value::numeric), 0)::text FROM chat_state_cache
       WHERE key_prefix = ${aisaHoldPrefix(organizationId)} AND expires_at > now()
       ${replacing === undefined ? sql`` : sql`AND cache_key <> ${replacing}`}) AS calls
  `, "objects");
  return { balance: BigInt(row!.balance), jobs: BigInt(row!.jobs), calls: BigInt(row!.calls) };
}

export async function readAvailableCredits(organizationId: string, db: Database = database, markup = readCreditMarkup()): Promise<AvailableCredits> {
  const { balance, jobs, calls } = await readCreditCommitments(organizationId, db, markup);
  const held = jobs + calls;
  return { balance, held, available: balance > held ? balance - held : BigInt(0) };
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

/**
 * Hold credits for a submitted social post. A post that was submitted before and never charged is held again, as a new
 * submission. Returns false for a post that was charged or belongs to another team.
 */
export async function holdSocialPost(input: {
  postId: string;
  organizationId: string;
  anchorMessageId: string;
  heldMicros: bigint;
  dueAt: Date;
}, db: Database = database): Promise<boolean> {
  const { postId: jobId, organizationId, anchorMessageId, heldMicros, dueAt } = input;
  const submission = { anchorMessageId, heldMicros, status: "pending" as const, ...socialPostSchedule(dueAt) };
  const { rowCount } = await db.insert(tables.aisaAsyncJob).values({ jobId, organizationId, ...submission }).onConflictDoUpdate({
    target: tables.aisaAsyncJob.jobId,
    set: { ...submission, createdAt: sql`now()`, chargedMicros: null, closedAt: null },
    setWhere: sql`${tables.aisaAsyncJob.organizationId} = ${organizationId} AND COALESCE(${tables.aisaAsyncJob.chargedMicros}, 0) = 0`,
  });
  return rowCount === 1;
}

/** Move a held post to another time. With `nextPollAt`, only while the row is as it was when the post was read. */
export async function rescheduleSocialPost(input: { postId: string; organizationId: string; dueAt: Date; nextPollAt?: Date | null }, db: Database = database) {
  await db.update(tables.aisaAsyncJob).set(socialPostSchedule(input.dueAt)).where(and(
    eq(tables.aisaAsyncJob.jobId, input.postId), eq(tables.aisaAsyncJob.organizationId, input.organizationId), eq(tables.aisaAsyncJob.status, "pending"),
    input.nextPollAt ? eq(tables.aisaAsyncJob.nextPollAt, input.nextPollAt) : undefined,
  ));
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
export type ClaimedSocialPost = { postId: string; organizationId: string; nextPollAt: Date };

/**
 * Push the next read of up to `limit` due jobs back. Reads come often at first and slow down with the time since `start`.
 * The due jobs are picked once, in a CTE: inside `IN (...)` Postgres may run the locking subquery again and exceed `limit`.
 */
function claimDue(kind: SQL, start: SQL, limit: number) {
  return sql`
    WITH due AS MATERIALIZED (
      SELECT "jobId" FROM aisa_async_job job
      WHERE status = 'pending' AND "nextPollAt" <= now() AND ${kind}
      ORDER BY "nextPollAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED
    )
    UPDATE aisa_async_job job
    SET "nextPollAt" = now() + CASE
      WHEN now() - ${start} < interval '10 minutes' THEN (${AISA_ASYNC_MIN_POLL_INTERVAL_MS} * interval '1 millisecond')
      WHEN now() - ${start} < interval '1 hour' THEN interval '5 minutes'
      ELSE interval '30 minutes' END
    FROM due WHERE job."jobId" = due."jobId"
  `;
}

/** Take up to `limit` due router jobs for one background read, so a concurrent or overlapping run skips them. */
export function claimDueAisaAsyncJobs(limit: number, db: Database = database): Promise<ClaimedAisaAsyncJob[]> {
  return db.execute<ClaimedAisaAsyncJob>(sql`
    ${claimDue(sql`NOT ${isSocialPost} AND "readCall" IS NOT NULL`, sql`job."createdAt"`, limit)}
    RETURNING job."jobId", job."organizationId", job."heldMicros", job."createdAt", job."readCall"
  `, "objects");
}

/** Take up to `limit` due social posts, the same way. */
export function claimDueSocialPosts(limit: number, db: Database = database): Promise<ClaimedSocialPost[]> {
  return db.execute<ClaimedSocialPost>(sql`
    ${claimDue(isSocialPost, socialPostDue, limit)}
    RETURNING job."jobId" AS "postId", job."organizationId", job."nextPollAt"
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
  const deadline = sql`CASE WHEN ${isSocialPost} THEN ${socialPostDue} + (${SOCIAL_POST_MAX_AGE_MS} * interval '1 millisecond')
    ELSE job."createdAt" + (${AISA_ASYNC_JOB_MAX_AGE_MS} * interval '1 millisecond') END`;
  return db.execute<ExpiredAisaAsyncJob>(sql`
    WITH due AS (
      SELECT "jobId", "readCall" IS NOT NULL AS "hadReadCall" FROM aisa_async_job job
      WHERE status = 'pending' AND (
        (${polledIds} AND ${deadline} <= now()) OR ${deadline} + interval '1 hour' <= now()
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
