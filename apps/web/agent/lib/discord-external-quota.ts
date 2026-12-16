import { db } from "@waka/db";
import { sql } from "drizzle-orm";

// One row per organization. PostgreSQL serializes concurrent mentions at the UTC day boundary.
export async function consumeDailyExternalTurn(orgId: string) {
  const limit = Number(process.env.DISCORD_DAILY_EXTERNAL_TURNS?.trim() || 100);
  if (!Number.isSafeInteger(limit) || limit < 1) return false;
  const rows = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES ('openwaka:discord-external-turns', ${orgId}, '1',
      (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET
      value = CASE WHEN chat_state_cache.expires_at <= now() THEN '1' ELSE (chat_state_cache.value::bigint + 1)::text END,
      expires_at = excluded.expires_at, updated_at = now()
    WHERE chat_state_cache.expires_at <= now() OR chat_state_cache.value::bigint < ${limit}
    RETURNING 1
  `, "objects");
  return rows.length > 0;
}
