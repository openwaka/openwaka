import { createHash } from "node:crypto";
import { db, tables } from "@waka/db";
import { sql } from "drizzle-orm";

const cache = tables.chatStateCache;

/** Whether a notice for this key may be sent now. Each key gets one in `minutes`, also when messages arrive together. */
export async function claimNotice(keyPrefix: string, minutes: number, ...key: (string | null | undefined)[]) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${keyPrefix} AND expires_at <= now()`);
  const expiresAt = sql`now() + make_interval(mins => ${minutes})`;
  const [claimed] = await db.insert(cache).values({
    keyPrefix, cacheKey: createHash("sha256").update(JSON.stringify(key)).digest("hex"), value: "1", expiresAt,
  }).onConflictDoUpdate({
    target: [cache.keyPrefix, cache.cacheKey], set: { expiresAt }, setWhere: sql`${cache.expiresAt} <= now()`,
  }).returning({ key: cache.cacheKey });
  return !!claimed;
}
