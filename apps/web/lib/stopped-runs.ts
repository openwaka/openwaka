import { db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";

const cache = tables.chatStateCache;
const PREFIX = "openwaka:stopped-run";
const KEEP_MS = 7 * 86_400_000;
const stopped = eq(cache.keyPrefix, PREFIX);
// PostgreSQL may test the value of any row before the prefix, and other prefixes do not all hold JSON.
const field = (name: "orgId" | "userId") => sql`CASE WHEN ${cache.keyPrefix} = ${PREFIX} THEN ${cache.value}::jsonb ->> ${name} END`;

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
  await db.delete(cache).where(and(stopped, lte(cache.expiresAt, new Date())));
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

/** Before a team or an account is deleted. */
export async function clearStoppedRuns(owner: { orgId: string } | { userId: string }) {
  await db.delete(cache).where(and(stopped, "orgId" in owner ? eq(field("orgId"), owner.orgId) : eq(field("userId"), owner.userId)));
}
