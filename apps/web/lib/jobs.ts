import { db, isJobId, jobOfThread, jobPrefix, parseWebThreadId, tables, webThreadId } from "@waka/db";
import type { JobChange } from "@waka/protocol/api";
import { newsOf, type News } from "@waka/protocol/news";
import { isVerbatim, readPromptAnswers } from "@waka/protocol/web-chat";
import type { Message } from "chat";
import { and, eq, inArray, notExists, sql, type SQL } from "drizzle-orm";

import { isUnifiedGoalsEnabled } from "./feature-flags";
import { jobTitle } from "./job-title";

/** Possession of a task ID, team visibility and admin rights grant no access to a discussion. */
export async function webTask(speaker: { orgId: string; memberId: string | null; userId: string | null }, threadId: unknown) {
  const web = parseWebThreadId(threadId);
  if (!web?.taskId || web.memberId !== speaker.memberId || !speaker.userId || !await isUnifiedGoalsEnabled(speaker.orgId)) return null;
  return await db.query.reminder.findFirst({
    where: {
      id: web.taskId, organizationId: speaker.orgId, createdByUserId: speaker.userId,
      executionMode: "turn", capMicros: { isNull: true }, status: { ne: "cancelled" },
      chat: { organizationId: speaker.orgId, platform: "web" },
      RAW: row => sql`EXISTS (SELECT 1 FROM member m WHERE m.id = ${web.memberId}
        AND m."userId" = ${row.createdByUserId} AND m."organizationId" = ${row.organizationId})`,
    },
  }) ?? null;
}

const cache = tables.chatStateCache;

/** Eve counts turns within a session, so a turn's ID alone can come back in the conversation's next one. */
export type JobTurn = { sessionId: string; turnId: string };

/**
 * What Waka knows about a job's conversation besides its messages: one `chat_state_cache` row, which begins with the
 * conversation and is deleted with it. A conversation without this row does not exist.
 */
export type JobRecord = {
  title: string;
  /** The member chose the title, so nothing else may change it. */
  renamed?: true;
  pinnedAt?: string | null;
  /** When the member archived it. `archivedSince` tells whether it still is. */
  archivedAt?: string | null;
  /** The turn that archived it, when the member said so in the conversation. */
  archivedIn?: JobTurn | null;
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

/** What a person typed into a field, as one line that PostgreSQL can store. */
export const oneLine = (text: string) => text.toWellFormed().replace(/[\s\p{Cc}]+/gu, " ").trim();

/** A turn asks whether to go on long before this, so one that says nothing for longer was interrupted. */
const WORKING_MS = 60 * 60_000;
export const mayStillWork = (since: string) => Date.now() - Date.parse(since) < WORKING_MS;

/** How the conversation stands. `ready` holds something that the member has not read. */
export function conversationState({ state, at, repliedAt = "", openedAt = "" }: JobRecord) {
  if (state === "working") return mayStillWork(at) ? state : "failed" as const;
  return state === "idle" && repliedAt > openedAt ? "ready" as const : state;
}

/** What the member reads as the job's name. A conversation with the ID of its task goes by the task's title until they rename it. */
export const shownTitle = (id: string, record: JobRecord | null, task: { id: string; title: string } | null) =>
  record && (record.renamed || task?.id !== id) ? record.title : task!.title;

/** Since when the conversation is archived. It comes back by itself once Waka writes there, in another turn than the one that archived it. */
export const archivedSince = ({ archivedAt, repliedAt = "" }: JobRecord) => archivedAt && archivedAt >= repliedAt ? archivedAt : null;

export async function readJob(memberId: string, jobId: string): Promise<JobRecord | null> {
  const [row] = await db.select({ value: cache.value }).from(cache).where(match(memberId, jobId));
  return row ? JSON.parse(row.value) as JobRecord : null;
}

/** All of the member's conversations about jobs, by job ID. */
export async function readJobs(memberId: string): Promise<Map<string, JobRecord>> {
  const rows = await db.select({ id: cache.cacheKey, value: cache.value }).from(cache).where(eq(cache.keyPrefix, jobPrefix(memberId)));
  return new Map(rows.map(({ id, value }) => [id, JSON.parse(value) as JobRecord]));
}

/** Waka's latest message in each of these conversations of the member's, by job ID. An expired history is gone. Each conversation is read from its end. */
async function latest<Columns extends Record<string, unknown>>(memberId: string, jobIds: string[], columns: SQL) {
  if (!jobIds.length) return [];
  const keys = jobIds.map((id) => "msg-history:" + webThreadId(memberId, id));
  return db.execute<Columns & { id: string }>(sql`
    SELECT job.id, last.* FROM unnest(${sql.param(jobIds)}::text[], ${sql.param(keys)}::text[]) AS job(id, key)
    CROSS JOIN LATERAL (
      SELECT ${columns} FROM chat_state_lists
      WHERE key_prefix = 'web' AND list_key = job.key AND (expires_at IS NULL OR expires_at > now())
        AND value::jsonb -> 'author' ->> 'isMe' = 'true'
      ORDER BY seq DESC LIMIT 1
    ) last
  `, "objects");
}

/** When the oldest message that this conversation still has was sent. Null without any: they expire, and the oldest go first. */
export async function historyStart(threadId: string): Promise<string | null> {
  const { rows: [row] } = await db.execute<{ at: string | null }>(sql`
    SELECT min(value::jsonb #>> '{metadata,dateSent}') AS at FROM chat_state_lists
    WHERE key_prefix = 'web' AND list_key = ${"msg-history:" + threadId} AND (expires_at IS NULL OR expires_at > now())
  `);
  return row?.at ?? null;
}

/** How Waka's latest reply begins in each of these conversations of the member's, by job ID. A card only asks, so it tells nothing. */
export async function readReplies(memberId: string, jobIds: string[]): Promise<Map<string, string>> {
  const rows = await latest<{ text: string | null }>(memberId, jobIds, sql`value::jsonb ->> 'text' AS text`);
  return new Map(rows.flatMap(({ id, text }) => {
    const line = text && !readPromptAnswers(text).length ? jobTitle(text.replace(/\s+/g, " ")) : "";
    return line ? [[id, line] as const] : [];
  }));
}

/** What a notification says about Waka's latest message in each of these conversations of the member's, by job ID. */
export async function readNews(memberId: string, jobs: { id: string; title: string; record: JobRecord }[]): Promise<Map<string, News>> {
  const rows = await latest<{ value: string }>(memberId, jobs.map(({ id }) => id), sql`value`);
  // Tests load this file with require, which does not take that package.
  const { stringifyMarkdown } = await import("chat");
  return new Map(rows.flatMap(({ id, value }) => {
    const { title, record } = jobs.find((job) => job.id === id)!;
    const { text, formatted, metadata: { dateSent } } = JSON.parse(value) as ReturnType<Message["toJSON"]>;
    // Waka explains a failure after it is noted, and not always. What it wrote before is not about it.
    const current = dateSent === record.repliedAt && (conversationState(record) !== "failed" || record.at === dateSent);
    const news = current && newsOf(isVerbatim(text) ? text : stringifyMarkdown(formatted), title);
    return news ? [[id, news] as const] : [];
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

/** The member renames, pins or archives the conversation, or takes that back. `turn` is where they said so. False when there is none. */
export async function keepJob(memberId: string, jobId: string, { title, pinned, archived }: JobChange, turn: JobTurn | null = null) {
  const now = new Date().toISOString();
  return change(memberId, jobId, fields({
    ...(title !== undefined && { title, renamed: true }),
    ...(pinned !== undefined && { pinnedAt: pinned ? now : null }),
    ...(archived !== undefined && { archivedAt: archived ? now : null, archivedIn: archived ? turn : null }),
  }));
}

/** The member has read what Waka wrote up to this time. */
export async function markJobOpened(memberId: string, jobId: string, openedAt: string) {
  await change(memberId, jobId, fields({ openedAt }));
}

/** Whether a thread still exists. One about a job is gone once the member deletes it, even while Waka works there. */
export async function threadExists(threadId: string) {
  const web = parseWebThreadId(threadId);
  if (web?.taskId) {
    const member = await db.query.member.findFirst({ where: { id: web.memberId }, columns: { organizationId: true, userId: true } });
    return !!member && !!await webTask({ orgId: member.organizationId, memberId: web.memberId, userId: member.userId }, threadId);
  }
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
 * Note that Waka writes in a thread now. What it says in the turn that archived the conversation, such as that it did, leaves
 * it archived. False when it was about a job that the member deleted meanwhile, so nothing may be written there. Never throws.
 */
export async function trackReply(threadId: string, date: Date, turn?: JobTurn): Promise<boolean> {
  if (parseWebThreadId(threadId)?.taskId) return threadExists(threadId);
  const job = jobOfThread(threadId);
  if (!job) return true;
  const at = date.toISOString(), written = fields({ at, repliedAt: at });
  const stillArchived = sql`${current} ->> 'archivedAt' >= COALESCE(${current} ->> 'repliedAt', '')`;
  return change(job.memberId, job.jobId, turn ? sql`${written} || CASE WHEN ${current} -> 'archivedIn' = ${JSON.stringify(turn)}::jsonb AND ${stillArchived}
    THEN ${fields({ archivedAt: at })} ELSE '{}'::jsonb END` : written).catch(() => {
    console.warn("Could not update a job's record");
    return true;
  });
}

/** Where the console shows a web thread. */
export function conversationPath(threadId: unknown) {
  const taskId = parseWebThreadId(threadId)?.taskId;
  if (taskId) return `/goals?chat=discuss-${taskId}`;
  const job = jobOfThread(threadId);
  return job ? `/chat?job=${job.jobId}` : "/chat";
}
