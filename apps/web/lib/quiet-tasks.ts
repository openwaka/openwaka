import { db, DOC_OPENED_PREFIX, DOC_REQUEST_PREFIX, DOC_REQUEST_SENT_PREFIX, QUIET_TASK_PREFIX, tables } from "@waka/db";
import { and, inArray, like, lt, or, sql } from "drizzle-orm";

const cache = tables.chatStateCache;

/** Removes what expired, requests to open a Doc included, and the questions about tasks that ended or are gone. */
export async function pruneQuietTasks(now = new Date()) {
  await db.delete(cache).where(and(
    or(
      inArray(cache.keyPrefix, [QUIET_TASK_PREFIX, DOC_OPENED_PREFIX]),
      like(cache.keyPrefix, DOC_REQUEST_PREFIX + "%"),
      like(cache.keyPrefix, DOC_REQUEST_SENT_PREFIX + "%"),
    ),
    lt(cache.expiresAt, now),
  ));
  await db.execute(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${QUIET_TASK_PREFIX}
      AND NOT EXISTS (SELECT 1 FROM reminder r WHERE r.id = cache_key AND r.status IN ('active', 'paused'))
  `);
}
