import { db, openChannelSecret, readParts, scheduledTriggerOf, sealChannelSecret, tables } from "@waka/db";
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";

const cache = tables.chatStateCache;
const PREFIX = "openwaka:stopped-run";
/** Where a notice about a stopped run was posted, so that a reply there can continue it. Apart from the run, whose later saves replace its value. */
const NOTICE_PREFIX = "openwaka:stopped-notice";
const KEEP_MS = 7 * 86_400_000;
const stopped = eq(cache.keyPrefix, PREFIX);
const kept = inArray(cache.keyPrefix, [PREFIX, NOTICE_PREFIX]);
// PostgreSQL may test the value of any row before the prefix, and other prefixes do not all hold JSON.
const field = (name: "orgId" | "userId") => sql`CASE WHEN ${kept} THEN ${cache.value}::jsonb ->> ${name} END`;
const dropExpired = () => db.delete(cache).where(and(kept, lte(cache.expiresAt, new Date())));

/**
 * `unsure`: the step started and nothing confirmed how it ended, so it may have taken effect. `not_run`: it never started.
 * `needs_approval`: it was not done, because nobody can approve during a run.
 */
export type RunStep = { name: string; input?: string; outcome: "done" | "failed" | "unsure" | "not_run" | "needs_approval" };

/** What a stopped run did. `steps` is null when they could not be read; `dropped` counts earlier ones left out of the list. */
export type StoppedRun = { reason: string; waitingFor?: string; steps: RunStep[] | null; dropped: number };

const notContinued = sql`CASE WHEN ${stopped} THEN NOT jsonb_exists(${cache.value}::jsonb, 'continued') END`;

type Owner = { orgId: string; userId: string };
type Continued = { at: string; messageId: string };
type Row = Owner & { sealed: string; continued?: Continued };

/**
 * The hook and the channel both save when a run settles, in no fixed order. A later save replaces an earlier one, except
 * when it does not know the steps or the run was already continued.
 */
export async function saveStoppedRun(owner: Owner, runId: string, run: StoppedRun) {
  await dropExpired();
  const value = JSON.stringify({ orgId: owner.orgId, userId: owner.userId, sealed: sealChannelSecret(JSON.stringify(run)) } satisfies Row);
  const insert = db.insert(cache).values({ keyPrefix: PREFIX, cacheKey: runId, value, expiresAt: new Date(Date.now() + KEEP_MS) });
  if (!run.steps) await insert.onConflictDoNothing();
  else await insert.onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: { value }, setWhere: notContinued });
}

const live = (owner: Owner) => and(stopped, eq(field("orgId"), owner.orgId), eq(field("userId"), owner.userId), gt(cache.expiresAt, new Date()));

/** Which of these runs their creator can continue. */
export async function continuableRuns(owner: Owner, runIds: string[]): Promise<Set<string>> {
  if (!runIds.length) return new Set();
  const rows = await db.select({ id: cache.cacheKey }).from(cache).where(and(live(owner), inArray(cache.cacheKey, runIds)));
  return new Set(rows.map((row) => row.id));
}

export async function readStoppedRun(owner: Owner, runId: string): Promise<{ run: StoppedRun; continued?: Continued } | null> {
  const [row] = await db.select({ value: cache.value }).from(cache).where(and(live(owner), eq(cache.cacheKey, runId)));
  if (!row) return null;
  const { sealed, continued } = JSON.parse(row.value) as Row;
  return { run: JSON.parse(openChannelSecret(sealed)) as StoppedRun, continued };
}

/** Notes the first message that continued the run, so a later one can be told that work may have gone on since. True for that message. */
export async function markContinued(owner: Owner, runId: string, messageId: string): Promise<boolean> {
  const continued: Continued = { at: new Date().toISOString(), messageId };
  const marked = await db.update(cache)
    .set({ value: sql`jsonb_set(${cache.value}::jsonb, '{continued}', ${JSON.stringify(continued)}::jsonb)::text` })
    .where(and(live(owner), eq(cache.cacheKey, runId), notContinued)).returning({ id: cache.cacheKey });
  return marked.length > 0;
}

/** Takes back the note of a message that was not accepted. */
export async function unmarkContinued(owner: Owner, runId: string, messageId: string) {
  await db.update(cache).set({ value: sql`(${cache.value}::jsonb - 'continued')::text` })
    .where(and(live(owner), eq(cache.cacheKey, runId), sql`CASE WHEN ${stopped} THEN ${cache.value}::jsonb #>> '{continued,messageId}' = ${messageId} END`));
}

/**
 * `earlier`: runs with older notices in the same thread that nobody replied to, newest first. `passed`: the last message
 * that left the notice to the next one, so that a second delivery of it does too.
 */
type Notice = Owner & { runId: string; messageId?: string; passed?: string; earlier?: string[] };
const EARLIER_NOTICES = 5;
const noticeRow = ({ orgId, userId }: Owner, thread: string) =>
  and(eq(cache.keyPrefix, NOTICE_PREFIX), eq(cache.cacheKey, JSON.stringify([orgId, userId, thread])));

/** Remembers the thread that shows a stopped run's notice. Does nothing for a run that is not kept. */
export async function saveStopNotice(runId: string, thread: string) {
  const [row] = await db.select({ value: cache.value }).from(cache).where(and(stopped, eq(cache.cacheKey, runId), gt(cache.expiresAt, new Date())));
  if (!row) return;
  const { orgId, userId } = JSON.parse(row.value) as Row;
  await dropExpired();
  const expiresAt = new Date(Date.now() + KEEP_MS);
  await db.insert(cache).values({
    keyPrefix: NOTICE_PREFIX, cacheKey: JSON.stringify([orgId, userId, thread]), value: JSON.stringify({ orgId, userId, runId } satisfies Notice), expiresAt,
  }).onConflictDoUpdate({
    target: [cache.keyPrefix, cache.cacheKey],
    set: { expiresAt, value: sql`(excluded.value::jsonb || CASE WHEN jsonb_exists(${cache.value}::jsonb, 'messageId') THEN '{}'::jsonb
      ELSE jsonb_build_object('earlier', jsonb_path_query_array(jsonb_build_array(${cache.value}::jsonb -> 'runId') ||
        COALESCE(${cache.value}::jsonb -> 'earlier', '[]'::jsonb), ${sql.raw(`'$[0 to ${EARLIER_NOTICES - 1}]'`)})) END)::text` },
    setWhere: sql`${cache.value}::jsonb ->> 'runId' <> ${runId}`,
  });
}

/** After a run of the same task finished its work in the thread: "continue" there no longer means its older stopped runs. */
export async function dropStopNotices(finishedRunId: string, thread: string) {
  const run = await db.query.reminderOccurrence.findFirst({
    where: { id: finishedRunId }, columns: { reminderId: true, createdAt: true },
    with: { reminder: { columns: { organizationId: true, createdByUserId: true } }, message: { columns: { parts: true } } },
  });
  const userId = run?.reminder.createdByUserId;
  if (!run?.message || !userId || scheduledTriggerOf(readParts(run.message.parts))?.taskOutcome !== "completed") return;
  await removeNotices({ orgId: run.reminder.organizationId, userId }, thread, async (runIds) => {
    // An older result can be sent again after a newer run stopped.
    const same = await db.query.reminderOccurrence.findMany({ where: { id: { in: runIds }, reminderId: run.reminderId, createdAt: { lte: run.createdAt } }, columns: { id: true } });
    return same.map(({ id }) => id);
  });
}

/** The chat app accepted this run's notice and then reported that it did not arrive. */
export async function withdrawStopNotice(runId: string, thread: string) {
  const [row] = await db.select({ value: cache.value }).from(cache).where(and(stopped, eq(cache.cacheKey, runId)));
  if (row) await removeNotices(JSON.parse(row.value) as Row, thread, async () => [runId]);
}

async function removeNotices({ orgId, userId }: Owner, thread: string, settled: (runIds: string[]) => Promise<string[]>) {
  const at = noticeRow({ orgId, userId }, thread);
  const [row] = await db.select({ value: cache.value }).from(cache).where(at);
  const notice = row && JSON.parse(row.value) as Notice;
  if (!row || !notice || notice.messageId) return;
  const runIds = [notice.runId, ...notice.earlier ?? []];
  const gone = await settled(runIds);
  const left = runIds.filter((id) => !gone.includes(id));
  if (left.length === runIds.length) return;
  const [runId, ...earlier] = left;
  // A notice or a reply that came in between has changed the value and wins.
  const unchanged = and(at, eq(cache.value, row.value));
  if (runId) await db.update(cache).set({ value: JSON.stringify({ ...notice, runId, earlier } satisfies Notice) }).where(unchanged);
  else await db.delete(cache).where(unchanged);
}

/** After the chat app accepted a post about a run: a stopped one can be continued there, and a finished one settles its task's older notices. */
export async function updateStopNotice(runId: unknown, thread: string, stopped: boolean) {
  if (typeof runId !== "string") return;
  await (stopped ? saveStopNotice : dropStopNotices)(runId, thread).catch(() => console.warn("Could not update the notice of a stopped run"));
}

/** The latest notice about this person's own task in the thread. Null for a message sent before the notice was there. */
export async function readStopNotice(owner: Owner, thread: string, sentAt?: number): Promise<Notice | null> {
  const [row] = await db.select({ value: cache.value, expiresAt: cache.expiresAt }).from(cache)
    .where(and(noticeRow(owner, thread), gt(cache.expiresAt, new Date())));
  if (!row || (sentAt !== undefined && sentAt <= row.expiresAt!.getTime() - KEEP_MS)) return null;
  return JSON.parse(row.value) as Notice;
}

/** Leaves the notice to the next message. */
export async function passStopNotice(owner: Owner, thread: string, messageId: string) {
  await db.update(cache).set({ value: sql`jsonb_set(${cache.value}::jsonb, '{passed}', to_jsonb(${messageId}::text))::text` }).where(noticeRow(owner, thread));
}

/** One reply uses a notice. True again for the same message, which a chat app can deliver twice. */
export async function claimStopNotice(owner: Owner, thread: string, runId: string, messageId: string): Promise<boolean> {
  const used = await db.update(cache)
    .set({ value: sql`jsonb_set(${cache.value}::jsonb, '{messageId}', to_jsonb(${messageId}::text))::text` })
    .where(and(noticeRow(owner, thread), sql`CASE WHEN ${cache.keyPrefix} = ${NOTICE_PREFIX} THEN ${cache.value}::jsonb ->> 'runId' = ${runId}
      AND COALESCE(${cache.value}::jsonb ->> 'messageId', ${messageId}) = ${messageId} END`))
    .returning({ key: cache.cacheKey });
  return used.length > 0;
}

/** Leaves the notice to the next reply when this one was not accepted. */
export async function releaseStopNotice(owner: Owner, thread: string, messageId: string) {
  await db.update(cache).set({ value: sql`(${cache.value}::jsonb - 'messageId')::text` })
    .where(and(noticeRow(owner, thread), sql`CASE WHEN ${cache.keyPrefix} = ${NOTICE_PREFIX} THEN ${cache.value}::jsonb ->> 'messageId' = ${messageId} END`));
}

/** Before a team or an account is deleted. */
export async function clearStoppedRuns(owner: { orgId: string } | { userId: string }) {
  await db.delete(cache).where(and(kept, "orgId" in owner ? eq(field("orgId"), owner.orgId) : eq(field("userId"), owner.userId)));
}
