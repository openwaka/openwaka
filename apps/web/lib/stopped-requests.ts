import { db, openChannelSecret, sealChannelSecret, tables, transaction, writeTaskSessionState } from "@waka/db";
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";

import type { ActivityChannel } from "./activity";

const cache = tables.chatStateCache;
const PREFIX = "openwaka:stopped-request";
const kept = eq(cache.keyPrefix, PREFIX);
// PostgreSQL may test the value of any row before the prefix, and other prefixes do not all hold JSON.
const field = (name: "orgId" | "userId" | "thread" | "state" | "startedAt" | "announcedAt" | "runTurnId") =>
  sql<string | null>`CASE WHEN ${kept} THEN ${cache.value}::jsonb ->> ${name} END`;
const live = () => and(kept, gt(cache.expiresAt, new Date()));
const byKey = (key: string) => and(kept, eq(cache.cacheKey, key));
const HOUR_MS = 3_600_000;
const CANCELLED_MS = 10 * 60_000;
const MAX_REQUESTS = 5, MAX_TURNS = 10;

/** WhatsApp takes a message only within 24 hours of the person's last one, so a request there waits a little less. */
export const waitHours = (channel: ActivityChannel) => channel === "whatsapp" ? 22 : 24;

/**
 * One message that asked for something. `digest` is missing when it had files, since it then never counts as the same request.
 * `slackTs` names a Slack message, so that one its author deleted is not continued.
 */
export type RequestText = { turnId: string; title: string; text: string; digest?: string; slackTs?: string };

type Plain = {
  orgId: string; userId: string; sessionId: string;
  /** The turns that credits stopped, so the notice of each can say that Waka continues. */
  turnIds: string[];
  /** Next Eve line at the latest stop, when no queued delivery or task needs earlier history. */
  startIndex?: number;
  channel: ActivityChannel;
  /** Slack only: the thread, because `!stop` there names a thread and no session. */
  thread?: string;
  at: string; state: "waiting" | "running" | "cancelled";
  startedAt?: string; announcedAt?: string; runTurnId?: string;
};
type Sealed = {
  auth: SessionAuthContext;
  /** Who could read the conversation at the stop. */
  audience: string;
  url: string | null;
  requests: RequestText[];
};
type Row = Plain & { sealed: string };
/** What one person asked for in one conversation and credits stopped. `key` names both. */
export type StoppedRequest = Plain & Sealed & { key: string };
export type StoppedRequestState = Plain & { key: string };

/** When a request stops waiting, counted from the latest stop. */
const waitsUntil = ({ at, channel }: Pick<Plain, "at" | "channel">) => new Date(Date.parse(at) + waitHours(channel) * HOUR_MS);

export const stoppedRequestKey = (sessionId: string, userId: string) => sessionId + "/" + userId;

const plain = (row: { cacheKey: string; value: string }): StoppedRequestState => {
  const { sealed: _, ...rest } = JSON.parse(row.value) as Row;
  return { ...rest, key: row.cacheKey };
};
const opened = (row: { cacheKey: string; value: string }): StoppedRequest =>
  ({ ...plain(row), ...JSON.parse(openChannelSecret((JSON.parse(row.value) as Row).sealed)) as Sealed });
const stored = ({ key: _, auth, audience, url, requests, ...rest }: StoppedRequest) =>
  JSON.stringify({ ...rest, sealed: sealChannelSecret(JSON.stringify({ auth, audience, url, requests } satisfies Sealed)) } satisfies Row);

type Transaction = Parameters<Parameters<typeof transaction>[0]>[0];
/** One change at a time for a team, so that two sweeps cannot both start a request. Never call out to a network inside. */
const locked = <T>(orgId: string, work: (tx: Transaction) => Promise<T>, options?: Parameters<typeof transaction>[1]) =>
  transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${PREFIX + ":" + orgId}, 0))`);
    return work(tx);
  }, options);

const ofPerson = ({ orgId, userId }: { orgId: string; userId: string }) => and(live(), eq(field("orgId"), orgId), eq(field("userId"), userId));

/** Takes out the requests that `gone` matches, and the row with the last of them. */
async function dropRequests(tx: Transaction, row: StoppedRequest, gone: (request: RequestText) => boolean) {
  const requests = row.requests.filter((request) => !gone(request));
  if (requests.length === row.requests.length) return;
  if (requests.length) await tx.update(cache).set({ value: stored({ ...row, requests }) }).where(byKey(row.key));
  else await tx.delete(cache).where(byKey(row.key));
}

/** The person asked for the same in another conversation. The newer one counts. Work that already goes on is left alone. */
async function dropSame(tx: Transaction, rows: StoppedRequest[], requests: RequestText[]) {
  const digests = new Set(requests.flatMap(({ digest }) => digest ?? []));
  for (const row of rows) if (row.state !== "cancelled" && !row.runTurnId) {
    await dropRequests(tx, row, ({ digest }) => digest !== undefined && digests.has(digest));
  }
}

/** Adds a stopped turn to what already waits in this conversation. Writes nothing once `signal` aborts. */
export async function saveStoppedRequest(stop: Omit<StoppedRequest, "key" | "turnIds" | "at" | "state"> & { turnId: string }, signal: AbortSignal, timeout: number) {
  const { turnId, ...rest } = stop;
  const key = stoppedRequestKey(stop.sessionId, stop.userId);
  await locked(stop.orgId, tx => writeTaskSessionState(stop.auth.attributes.webThreadId, stop.sessionId, async () => {
    const rows = (await tx.select().from(cache).where(ofPerson(stop))).map(opened);
    // What was already announced, or that the person called off, had its one chance.
    const earlier = rows.find((row) => row.key === key && row.state === "waiting");
    const digests = new Set(stop.requests.map(({ digest }) => digest));
    const requests = [
      ...earlier?.requests.filter((request) => request.turnId !== turnId && !(request.digest && digests.has(request.digest))) ?? [], ...stop.requests,
    ].slice(-MAX_REQUESTS);
    const now = new Date(), at = now.toISOString();
    const row = {
      value: stored({ ...rest, key, requests, turnIds: [...new Set([...earlier?.turnIds ?? [], turnId])].slice(-MAX_TURNS), at, state: "waiting" }),
      expiresAt: waitsUntil({ at, channel: stop.channel }), updatedAt: now,
    };
    await dropSame(tx, rows.filter((other) => other.key !== key), stop.requests);
    await tx.insert(cache).values({ keyPrefix: PREFIX, cacheKey: key, ...row }).onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: row });
    signal.throwIfAborted();
  }, tx), { timeout, maxWait: timeout });
}

export async function readStoppedRequest(key: string): Promise<StoppedRequest | null> {
  const [row] = await db.select().from(cache).where(and(live(), eq(cache.cacheKey, key)));
  return row ? opened(row) : null;
}

/** What this turn's notice has to say about the person's request here. Null when nothing was saved for the turn. */
export async function stoppedTurn(sessionId: string, userId: string, turnId: string): Promise<StoppedRequestState | null> {
  const [row] = await db.select().from(cache).where(and(live(), eq(cache.cacheKey, stoppedRequestKey(sessionId, userId))));
  const stop = row && plain(row);
  return stop?.turnIds.includes(turnId) ? stop : null;
}

/** A message that Waka now works on replaces what waits in its conversation, and the same request elsewhere. */
export async function supersedeStoppedRequests(owner: { orgId: string; userId: string }, sessionId: string, requests: RequestText[]): Promise<StoppedRequestState | null> {
  const rows = await db.select({ key: cache.cacheKey }).from(cache).where(ofPerson(owner));
  if (!rows.length) return null;
  const key = stoppedRequestKey(sessionId, owner.userId);
  return locked(owner.orgId, async (tx) => {
    const [mine] = await tx.delete(cache).where(byKey(key)).returning();
    await dropSame(tx, (await tx.select().from(cache).where(ofPerson(owner))).map(opened), requests);
    return mine ? plain(mine) : null;
  });
}

/** Some of a person's requests in a conversation no longer need an answer. */
export const forgetRequests = (orgId: string, key: string, gone: (request: RequestText) => boolean) => locked(orgId, async (tx) => {
  const [row] = await tx.select().from(cache).where(byKey(key));
  if (row) await dropRequests(tx, opened(row), gone);
});

/** The stopped turn had answered in full after all. */
export async function forgetStoppedTurn({ orgId, userId }: { orgId: string; userId: string }, sessionId: string, turnId: string) {
  if (await stoppedTurn(sessionId, userId, turnId)) await forgetRequests(orgId, stoppedRequestKey(sessionId, userId), (request) => request.turnId === turnId);
}

export async function removeStoppedRequest(key: string): Promise<StoppedRequestState | null> {
  const [row] = await db.delete(cache).where(byKey(key)).returning();
  return row ? plain(row) : null;
}

/** The person called it off with this turn. The row stays a moment, so that the notice of the turn can answer. */
export async function cancelStoppedRequest(key: string, turnId: string): Promise<StoppedRequestState | null> {
  const [row] = await db.update(cache).set({
    value: sql`(${cache.value}::jsonb || ${JSON.stringify({ state: "cancelled", turnIds: [turnId] } satisfies Partial<Plain>)}::jsonb)::text`,
    expiresAt: new Date(Date.now() + CANCELLED_MS),
  }).where(and(live(), eq(cache.cacheKey, key), inArray(field("state"), ["waiting", "running"]))).returning();
  return row ? plain(row) : null;
}

/** `!stop` in a Slack thread, or in a whole direct message channel, which `thread` then names without a message. */
export async function clearStoppedThread(owner: { orgId: string; userId: string }, thread: string): Promise<StoppedRequestState[]> {
  const rows = await db.delete(cache).where(and(ofPerson(owner), sql`(${field("thread")} = ${thread} OR starts_with(${field("thread")}, ${thread + ":"}))`)).returning();
  return rows.map(plain);
}

/** Limits a sweep to these teams. Only tests do, because their files share a database. */
const only = (orgIds?: string[]) => orgIds && inArray(field("orgId"), orgIds);

/** Teams with a request that waits, the longest wait first. */
export async function teamsWithStoppedRequests(orgIds?: string[]): Promise<string[]> {
  const rows = await db.select({ orgId: field("orgId") }).from(cache).where(and(live(), eq(field("state"), "waiting"), only(orgIds)))
    .groupBy(sql`1`).orderBy(sql`min(${cache.updatedAt})`);
  return rows.map((row) => row.orgId!);
}

/** Starts the team's next request: one at a time, and none that this sweep already tried, which `before` leaves out. */
export function claimStoppedRequest(orgId: string, before: Date): Promise<StoppedRequest | null> {
  return locked(orgId, async (tx) => {
    const rows = await tx.select().from(cache).where(and(live(), eq(field("orgId"), orgId))).orderBy(cache.updatedAt);
    const next = rows.find((row) => plain(row).state === "waiting" && row.updatedAt < before);
    if (!next || rows.some((row) => plain(row).state === "running")) return null;
    const request: StoppedRequest = { ...opened(next), state: "running", startedAt: new Date().toISOString() };
    await tx.update(cache).set({
      // Readers skip an expired row, and one that starts in its last minutes still has to finish.
      value: stored(request), expiresAt: new Date(Math.max(next.expiresAt!.getTime(), Date.now() + HOUR_MS)), updatedAt: new Date(),
    }).where(byKey(next.cacheKey));
    return request;
  });
}

const patch = async (key: string, set: Partial<Plain>, where = sql`true`, expiresAt?: Date) => {
  const [row] = await db.update(cache).set({ value: sql`(${cache.value}::jsonb || ${JSON.stringify(set)}::jsonb)::text`, updatedAt: new Date(), expiresAt })
    .where(and(live(), eq(cache.cacheKey, key), eq(field("state"), "running"), where)).returning();
  return row ? opened(row) : null;
};

/** Nothing was posted yet, so it waits for a later sweep behind the team's others, and no longer than before the claim. */
export const releaseStoppedRequest = (stop: StoppedRequest) => patch(stop.key, { state: "waiting" }, sql`${field("announcedAt")} IS NULL`, waitsUntil(stop));
/** The person was told that Waka continues. */
export const announceStoppedRequest = (key: string) => patch(key, { announcedAt: new Date().toISOString() });
/** This turn does the work. Null when the person called it off or wrote something else in between. */
export const startStoppedRequest = (key: string, turnId: string) => patch(key, { runTurnId: turnId });
/** Leaves the row to the next sweep, which tells the person. */
export const overdueStoppedRequest = (key: string) => patch(key, { startedAt: new Date(0).toISOString() });

const inSession = (sessionId: string) => sql`starts_with(${cache.cacheKey}, ${stoppedRequestKey(sessionId, "")})`;

/** What was announced in this conversation and has no turn yet. */
export async function announcedRequest(sessionId: string): Promise<StoppedRequest | null> {
  const [row] = await db.select().from(cache).where(and(live(), inSession(sessionId), eq(field("state"), "running"),
    sql`${field("announcedAt")} IS NOT NULL`, sql`${field("runTurnId")} IS NULL`)).limit(1);
  return row ? opened(row) : null;
}

/**
 * By turn, since a message that joins the turn replaces its identity and with it the key of the request. What the person
 * called off stays, because the notice of the turn can still ask for it.
 */
export async function finishStoppedRequest(sessionId: string, turnId: string) {
  await db.delete(cache).where(and(kept, inSession(sessionId), eq(field("runTurnId"), turnId), eq(field("state"), "running")));
}

/** Takes out what waited too long. */
export async function expireStoppedRequests(orgIds?: string[]): Promise<StoppedRequestState[]> {
  return (await db.delete(cache).where(and(kept, lte(cache.expiresAt, new Date()), only(orgIds))).returning()).map(plain);
}

/** Takes out what started more than `ms` ago and never settled. Each is returned once, so its notice is posted once at most. */
export async function overdueStoppedRequests(ms: number, orgIds?: string[]): Promise<StoppedRequest[]> {
  const rows = await db.delete(cache).where(and(live(), eq(field("state"), "running"), only(orgIds),
    sql`CASE WHEN ${kept} THEN (${cache.value}::jsonb ->> 'startedAt')::timestamptz <= ${new Date(Date.now() - ms).toISOString()}::timestamptz END`)).returning();
  return rows.map(opened);
}

/** For the Billing page: the reader's own requests, newest first, and only how many the rest of the team has. */
export async function listStoppedRequests({ orgId, userId }: { orgId: string; userId: string }) {
  const rows = await db.select().from(cache).where(and(live(), eq(field("orgId"), orgId), inArray(field("state"), ["waiting", "running"])));
  const own = rows.filter((row) => plain(row).userId === userId);
  return { own: own.map(opened).sort((a, b) => b.at.localeCompare(a.at)), others: rows.length - own.length };
}

/** Before a team or an account is deleted. */
export async function clearStoppedRequests(owner: { orgId: string } | { userId: string }) {
  await db.delete(cache).where(and(kept, "orgId" in owner ? eq(field("orgId"), owner.orgId) : eq(field("userId"), owner.userId)));
}
