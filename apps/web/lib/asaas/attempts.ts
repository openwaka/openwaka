import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";

/**
 * Asaas has no idempotency key, and its docs do not say how soon a new charge shows up in a search. This remembers one
 * attempt per charge or payer for a while: started, or done with the ID Asaas gave. Two turns cannot both send it, and an
 * unknown result keeps the next try from sending it again before a search can be trusted.
 */
const PREFIX = "asaas-attempt";
const MINUTES = 15;
const STARTED = "started";

const attemptKey = (organizationId: string, what: string) => createHash("sha256").update(JSON.stringify([organizationId, what])).digest("hex");

/** Null when this caller may send the request now. Otherwise what the earlier attempt left. */
export async function beginAttempt(organizationId: string, what: string): Promise<{ id: string | null } | null> {
  const key = attemptKey(organizationId, what);
  const started = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${PREFIX}, ${key}, ${STARTED}, now() + make_interval(mins => ${MINUTES}))
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at
    WHERE chat_state_cache.expires_at <= now()
    RETURNING 1
  `, "objects");
  return started.length ? null : await earlierAttempt(organizationId, what) ?? { id: null };
}

export async function earlierAttempt(organizationId: string, what: string): Promise<{ id: string | null } | null> {
  const [row] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = ${PREFIX} AND cache_key = ${attemptKey(organizationId, what)} AND expires_at > now()
  `, "objects");
  return row ? { id: row.value === STARTED ? null : row.value } : null;
}

export async function finishAttempt(organizationId: string, what: string, id: string) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${PREFIX}, ${attemptKey(organizationId, what)}, ${id}, now() + make_interval(mins => ${MINUTES}))
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at
  `);
}

/** Nothing was created, or what was created is cancelled, so it may be sent again. */
export async function clearAttempt(organizationId: string, what: string) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${PREFIX} AND cache_key = ${attemptKey(organizationId, what)}`);
}
