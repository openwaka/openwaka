import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";

import { db } from "./client";
import { whatsappKeyPrefix } from "./whatsapp";

/**
 * The countries where Meta refuses every message from a business number: one `chat_state_cache` row per number and country,
 * which expires seven days after the last refusal. Its value lists the messages Meta sent there since that refusal. One of them
 * has to arrive to prove that the block is over, because people also receive and read messages from before it. The value is then
 * `false`, and the row stays so that a repeated webhook cannot bring the block back. Message IDs contain the phone number, so only their hash is kept.
 */
const COUNTRY_BLOCK_KEY = "country-block:";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** `at` is when Meta reports that the message was refused, left its servers or arrived. Repeated reports change nothing. */
export async function recordWhatsappCountryStatus(
  { phoneNumberId, country, messageId, status, at }:
  { phoneNumberId: string; country: string; messageId: string; status: "refused" | "sent" | "arrived"; at: Date },
): Promise<void> {
  const keyPrefix = whatsappKeyPrefix(phoneNumberId);
  const cacheKey = COUNTRY_BLOCK_KEY + country;
  const message = createHash("sha256").update(messageId).digest("hex");
  const expiresAt = sql`${new Date(at.getTime() + TTL_MS).toISOString()}::timestamptz`;
  if (status === "refused") {
    await db.execute(sql`
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at) VALUES (${keyPrefix}, ${cacheKey}, '[]', ${expiresAt})
      ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = now()
      WHERE chat_state_cache.expires_at < excluded.expires_at
    `);
  } else if (status === "sent") {
    await db.execute(sql`
      UPDATE chat_state_cache SET value = (value::jsonb || to_jsonb(${message}::text))::text, updated_at = now()
      WHERE key_prefix = ${keyPrefix} AND cache_key = ${cacheKey} AND expires_at < ${expiresAt}
        AND value <> 'false' AND NOT value::jsonb ? ${message}
    `);
  } else {
    await db.execute(sql`
      UPDATE chat_state_cache SET value = 'false', updated_at = now()
      WHERE key_prefix = ${keyPrefix} AND cache_key = ${cacheKey} AND value::jsonb ? ${message}
    `);
  }
}

/** ISO codes of the countries this number cannot reach now. */
export async function whatsappBlockedCountries(phoneNumberId: string): Promise<string[]> {
  const rows = await db.execute<{ country: string }>(sql`
    SELECT substr(cache_key, ${COUNTRY_BLOCK_KEY.length + 1}) AS country FROM chat_state_cache
    WHERE key_prefix = ${whatsappKeyPrefix(phoneNumberId)} AND starts_with(cache_key, ${COUNTRY_BLOCK_KEY})
      AND value <> 'false' AND expires_at > now()
    ORDER BY cache_key
  `, "objects");
  return rows.map(({ country }) => country);
}
