import { and, asc, eq, lte } from "drizzle-orm";

import { db, type Database } from "./client";
import { chatStateCache as cache } from "./schema";

const QUEUE = "openwaka:session-to-end";
const RUN_LIMIT = 10;
const RETRY_MS = 5 * 60_000;

/**
 * Queue the Eve sessions of deleted private chats, in the transaction that deletes them. Eve's host keeps what was said until a
 * session is over, and one that waits for an answer never ends by itself. An entry holds only the session's ID.
 */
export async function queueSessionEnds(tx: Database, sessionIds: Iterable<string>): Promise<void> {
  // This queue uses updatedAt as the next eligible attempt time.
  const rows = [...new Set(sessionIds)].map((cacheKey) => ({ keyPrefix: QUEUE, cacheKey, value: "", updatedAt: new Date() }));
  if (rows.length) await tx.insert(cache).values(rows).onConflictDoNothing();
}

/** Only the Eve agent can end a session, so its schedule passes `end`. One that fails is tried again later. */
export async function endQueuedSessions(end: (sessionId: string) => Promise<void>, now = new Date()): Promise<void> {
  const queued = eq(cache.keyPrefix, QUEUE);
  const due = await db.select({ id: cache.cacheKey }).from(cache).where(and(queued, lte(cache.updatedAt, now)))
    .orderBy(asc(cache.updatedAt)).limit(RUN_LIMIT);
  await Promise.all(due.map(async ({ id }) => {
    const row = and(queued, eq(cache.cacheKey, id));
    try {
      await end(id);
      await db.delete(cache).where(row);
    } catch {
      console.warn("Could not end the session of a deleted chat");
      await db.update(cache).set({ updatedAt: new Date(now.getTime() + RETRY_MS) }).where(row);
    }
  }));
}
