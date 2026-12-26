import { db, isJobId, jobOfThread, jobPrefix, tables, webThreadId } from "@waka/db";
import { readPromptAnswers } from "@waka/protocol/web-chat";
import { and, eq, inArray, notExists, sql, type SQL } from "drizzle-orm";

const cache = tables.chatStateCache;
const TITLE_CHARS = 80;

/**
 * What Waka knows about a job's conversation besides its messages: one `chat_state_cache` row, which begins with the
 * conversation and is deleted with it. A conversation without this row does not exist.
 */
export type JobRecord = {
  title: string;
  service: string | null;
  /** The scheduled task that runs the job. */
  taskId: string | null;
  /** What Waka does with the messages here. */
  state: "idle" | "working" | "asks" | "failed";
  /** The scheduled run that `state` is about, when that run has a session of its own beside the conversation's. */
  run?: string | null;
  /** When something last happened here. */
  at: string;
  /** When Waka last wrote here. */
  repliedAt?: string;
  /** Up to when the member has read what Waka wrote. */
  openedAt?: string;
  /** The messages that the app wrote in the member's name. History leaves them out. */
  quiet?: string[];
};

const match = (memberId: string, jobId: string) => and(eq(cache.keyPrefix, jobPrefix(memberId)), eq(cache.cacheKey, jobId));
const current = sql`${cache.value}::jsonb`;
const fields = (patch: Partial<JobRecord>) => sql`${JSON.stringify(patch)}::jsonb`;

/** The first line that says something, at most 80 characters. */
export function jobTitle(...texts: (string | null | undefined)[]) {
  const line = texts.flatMap((text) => text?.split("\n") ?? []).map((text) => text.replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
  const chars = Array.from(line);
  return chars.length <= TITLE_CHARS ? line : chars.slice(0, TITLE_CHARS - 1).join("").trimEnd() + "…";
}

/** A turn asks whether to go on long before this, so one that says nothing for longer was interrupted. */
const WORKING_MS = 60 * 60_000;
export const mayStillWork = (since: string) => Date.now() - Date.parse(since) < WORKING_MS;

/** How the conversation stands. `ready` holds something that the member has not read. */
export function conversationState({ state, at, repliedAt = "", openedAt = "" }: JobRecord) {
  if (state === "working") return mayStillWork(at) ? state : "failed" as const;
  return state === "idle" && repliedAt > openedAt ? "ready" as const : state;
}

export async function readJob(memberId: string, jobId: string): Promise<JobRecord | null> {
  const [row] = await db.select({ value: cache.value }).from(cache).where(match(memberId, jobId));
  return row ? JSON.parse(row.value) as JobRecord : null;
}

/** All of the member's conversations about jobs, by job ID. */
export async function readJobs(memberId: string): Promise<Map<string, JobRecord>> {
  const rows = await db.select({ id: cache.cacheKey, value: cache.value }).from(cache).where(eq(cache.keyPrefix, jobPrefix(memberId)));
  return new Map(rows.map(({ id, value }) => [id, JSON.parse(value) as JobRecord]));
}

/**
 * How Waka's latest reply begins in each of these conversations of the member's, by job ID. A card only asks, so it tells
 * nothing, and an expired history is gone. Each conversation is read from its end.
 */
export async function readReplies(memberId: string, jobIds: string[]): Promise<Map<string, string>> {
  if (!jobIds.length) return new Map();
  const keys = jobIds.map((id) => "msg-history:" + webThreadId(memberId, id));
  const rows = await db.execute<{ id: string; text: string | null }>(sql`
    SELECT job.id, last.text FROM unnest(${sql.param(jobIds)}::text[], ${sql.param(keys)}::text[]) AS job(id, key)
    CROSS JOIN LATERAL (
      SELECT value::jsonb ->> 'text' AS text FROM chat_state_lists
      WHERE key_prefix = 'web' AND list_key = job.key AND (expires_at IS NULL OR expires_at > now())
        AND value::jsonb -> 'author' ->> 'isMe' = 'true'
      ORDER BY seq DESC LIMIT 1
    ) last
  `, "objects");
  return new Map(rows.flatMap(({ id, text }) => {
    const line = text && !readPromptAnswers(text).length ? jobTitle(text.replace(/\s+/g, " ")) : "";
    return line ? [[id, line] as const] : [];
  }));
}

/** Several turns, runs and requests write one record, so each changes only its own fields. False when there is none. */
async function change(memberId: string, jobId: string, patch: SQL, only?: SQL) {
  const { rowCount } = await db.update(cache).set({ value: sql`(${current} || ${patch})::text`, updatedAt: new Date() })
    .where(and(match(memberId, jobId), only));
  return Boolean(rowCount);
}

/**
 * Begin a job's conversation. True when it is new. One that has begun stays as it is, and only learns which message is
 * `quiet`: the app sends the first message again when it did not go through.
 */
export async function startJob(memberId: string, jobId: string, job: Pick<JobRecord, "title" | "service" | "taskId">, quiet?: string): Promise<boolean> {
  const record: JobRecord = { ...job, state: "idle", at: new Date().toISOString(), ...(quiet !== undefined && { quiet: [quiet] }) };
  const created = await db.insert(cache).values({ keyPrefix: jobPrefix(memberId), cacheKey: jobId, value: JSON.stringify(record) })
    .onConflictDoNothing().returning({ key: cache.cacheKey });
  if (!created.length && quiet !== undefined) {
    await change(memberId, jobId, sql`jsonb_build_object('quiet', COALESCE(${current} -> 'quiet', '[]'::jsonb) || ${JSON.stringify([quiet])}::jsonb)`);
  }
  return created.length > 0;
}

/** The member has read what Waka wrote up to this time. */
export async function markJobOpened(memberId: string, jobId: string, openedAt: string) {
  await change(memberId, jobId, fields({ openedAt }));
}

/** Whether a thread still exists. One about a job is gone once the member deletes it, even while Waka works there. */
export async function threadExists(threadId: string) {
  const job = jobOfThread(threadId);
  return !job || await readJob(job.memberId, job.jobId) !== null;
}

/** The thread of a job that this member has begun. Null for any other ID. */
export async function ownJobThread({ organizationId, userId }: { organizationId: string; userId: string }, jobId: unknown) {
  if (!isJobId(jobId)) return null;
  const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
  return member && await readJob(member.id, jobId) ? webThreadId(member.id, jobId) : null;
}

/**
 * Note that a new scheduled task runs the job of this thread, if it is about one. With `keep` the one that already does
 * stays, as long as it is not finished. Never throws: the task exists by now.
 */
export async function linkJobTask(threadId: unknown, taskId: string, { keep = false } = {}) {
  const job = jobOfThread(threadId);
  if (!job) return;
  const { reminder } = tables;
  const running = db.select({ id: reminder.id }).from(reminder)
    .where(and(sql`${reminder.id} = ${current} ->> 'taskId'`, inArray(reminder.status, ["active", "paused"])));
  await change(job.memberId, job.jobId, fields({ taskId }), keep ? notExists(running) : undefined)
    .catch(() => console.warn("Could not update a job's record"));
}

/** States that belong to another turn and that a new one must not hide: an open question, and work that goes on. */
const STAYS = { asks: [], working: ["asks"], idle: ["asks", "working"], failed: ["asks", "working"] } satisfies Record<JobRecord["state"], JobRecord["state"][]>;

/**
 * Note what just happened in a thread, if it is about a job. `run` is the scheduled run it happened in, when that has a
 * session of its own. `only` limits the change to one state before it. Never throws: the turn matters more than its record.
 */
export async function trackJob(threadId: unknown, state: JobRecord["state"], { run = null, only }: { run?: string | null; only?: JobRecord["state"] } = {}) {
  const job = jobOfThread(threadId);
  if (!job) return;
  const next = fields({ state, run });
  const sameTurn = sql`COALESCE(${current} ->> 'run', '') = ${run ?? ""}`;
  const stays = STAYS[state].map((name) => sql`${name}`);
  const patch = stays.length
    ? sql`CASE WHEN NOT ${sameTurn} AND ${current} ->> 'state' IN (${sql.join(stays, sql`, `)}) THEN '{}'::jsonb ELSE ${next} END` : next;
  await change(job.memberId, job.jobId, sql`${fields({ at: new Date().toISOString() })} || ${patch}`,
    only && sql`${sameTurn} AND ${current} ->> 'state' = ${only}`).catch(() => console.warn("Could not update a job's record"));
}

/**
 * Note that Waka writes in a thread now. False when it was about a job that the member deleted meanwhile, so nothing may be
 * written there. Never throws.
 */
export async function trackReply(threadId: string, at: Date): Promise<boolean> {
  const job = jobOfThread(threadId);
  if (!job) return true;
  return change(job.memberId, job.jobId, fields({ at: at.toISOString(), repliedAt: at.toISOString() })).catch(() => {
    console.warn("Could not update a job's record");
    return true;
  });
}

/** Where the console shows a web thread. */
export function conversationPath(threadId: unknown) {
  const job = jobOfThread(threadId);
  return job ? `/chat?job=${job.jobId}` : "/chat";
}
