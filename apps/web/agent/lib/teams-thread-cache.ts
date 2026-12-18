import { db, teamsThreadCacheKey, type TeamsThread } from "@waka/db";
import { sql } from "drizzle-orm";

import type { TeamsConnection } from "../../lib/teams-connection";

export const TEAMS_FOLLOW_MS = 7 * 24 * 60 * 60_000;
type Thread = Pick<TeamsThread, "conversationId" | "replyToActivityId">;
type Entry = { id: string; sender: string; text: string };

function key(connection: TeamsConnection, thread: Thread) {
  return teamsThreadCacheKey(connection.organizationId, connection.id, thread);
}

export async function readTeamsThread(connection: TeamsConnection, thread: Thread) {
  const [row] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = 'openwaka:teams-thread'
    AND cache_key = ${key(connection, thread)} AND expires_at > now()
  `, "objects");
  const state: { followedUntil?: number; messages: Entry[] } = row ? JSON.parse(row.value) : { messages: [] };
  return { followed: (state.followedUntil ?? 0) > Date.now(), messages: state.messages };
}

export async function recordTeamsMessage(connection: TeamsConnection, thread: Thread, entry: Entry, sent = false) {
  if (!thread.replyToActivityId || !entry.id) return;
  const cacheKey = key(connection, thread);
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${cacheKey}, 0))`);
    const [row] = await tx.execute<{ value: string }>(sql`
      SELECT value FROM chat_state_cache WHERE key_prefix = 'openwaka:teams-thread' AND cache_key = ${cacheKey} AND expires_at > now()
    `, "objects");
    const state: { followedUntil?: number; messages: Entry[] } = row ? JSON.parse(row.value) : { messages: [] };
    if (sent) state.followedUntil = Date.now() + TEAMS_FOLLOW_MS;
    state.messages = [...state.messages.filter(item => item.id !== entry.id), { ...entry, text: entry.text.slice(0, 4000) }].slice(-50);
    await tx.execute(sql`
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      VALUES ('openwaka:teams-thread', ${cacheKey}, ${JSON.stringify(state)}, now() + interval '7 days')
      ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = now()
    `);
  });
}

// The cache table is shared across adapters. Only expire rows in the Teams namespace.
export async function pruneExpiredTeamsState() {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix LIKE 'openwaka:teams-%' AND expires_at <= now()`);
}

export function recordTeamsPost(connection: TeamsConnection, thread: Thread, id: string, text: string) {
  return recordTeamsMessage(connection, thread, { id, text, sender: "Waka" }, true)
    .catch(() => console.warn("Could not cache Teams post"));
}
