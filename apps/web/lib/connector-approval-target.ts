import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";

type ConnectorPin = "connector-disconnect-target" | "connector-batch-target" | "ads-execute-target" | "ads-disconnect-target";
// A batch follows the lifetime of its native interaction. The call-settled hook clears withdrawals.
const CONNECTOR_TARGET_TTL_MS: Partial<Record<ConnectorPin, number>> = {
  "connector-disconnect-target": 2 * 60 * 60 * 1000,
  "ads-execute-target": 7 * 24 * 60 * 60 * 1000,
  "ads-disconnect-target": 7 * 24 * 60 * 60 * 1000,
};

function targetKey(orgId: string, userId: string, callId: string): string {
  return createHash("sha256").update(JSON.stringify([orgId, userId, callId])).digest("hex");
}

/** Pin the exact target of a connector approval (write-once per callId). */
export async function rememberConnectorTarget(prefix: ConnectorPin, orgId: string, userId: string, callId: string, target: string): Promise<void> {
  let expiresAt: string | null = null;
  const ttl = CONNECTOR_TARGET_TTL_MS[prefix];
  if (ttl) {
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${prefix} AND expires_at <= now()`);
    expiresAt = new Date(Date.now() + ttl).toISOString();
  }
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${prefix}, ${targetKey(orgId, userId, callId)}, ${target}, ${expiresAt})
    ON CONFLICT (key_prefix, cache_key) DO NOTHING
  `);
}

/** Atomically claim the target pinned before the approval opened. */
export async function consumeConnectorTarget(prefix: ConnectorPin, orgId: string, userId: string, callId: string): Promise<string | null> {
  const rows = await db.execute<{ value: string }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${prefix} AND cache_key = ${targetKey(orgId, userId, callId)} AND (expires_at IS NULL OR expires_at > now())
    RETURNING value
  `, "objects");
  return rows[0]?.value ?? null;
}

/** Eve can recheck request policy on resume. Only the actual member response marks a batch as executable. */
export async function approveBatchTarget(orgId: string, userId: string, callId: string, selection: string): Promise<boolean> {
  const rows = await db.execute<{ value: string }>(sql`
    UPDATE chat_state_cache SET value = 'approved:' || value || ':' || ${selection}
    WHERE key_prefix = 'connector-batch-target' AND cache_key = ${targetKey(orgId, userId, callId)}
      AND value NOT LIKE 'approved:%'
    RETURNING value
  `, "objects");
  return rows.length === 1;
}
