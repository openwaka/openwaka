import { selectedIndices } from "./batch-selection";
import { db, type ConnectionAccount } from "@waka/db";
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";

type ConnectorPin = "connector-disconnect-target" | "connector-batch-target" | "connector-action-target";

/** A reconnect can replace the grant without changing the local row or its display name. */
export function connectorGrant({ id, connectedAccountId, providerConfigId, subjectId, label, scope }: ConnectionAccount) {
  return JSON.stringify({ id, connectedAccountId, providerConfigId, subjectId, label, scope });
}

function targetKey(orgId: string, userId: string, callId: string): string {
  return createHash("sha256").update(JSON.stringify([orgId, userId, callId])).digest("hex");
}

/** Pin the exact target of a connector approval (write-once per callId). */
export async function rememberConnectorTarget(prefix: ConnectorPin, orgId: string, userId: string, callId: string, target: string): Promise<void> {
  // Pins live as long as their native interactions. The call-settled hook clears withdrawals.
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value)
    VALUES (${prefix}, ${targetKey(orgId, userId, callId)}, ${target})
    ON CONFLICT (key_prefix, cache_key) DO NOTHING
  `);
}

/** Read only the validated selection count at settlement. Execution still owns the one-time claim. */
export async function approvedBatchCount(orgId: string, userId: string, sessionId: string, callId: string, rows: number) {
  const key = targetKey(orgId, userId, JSON.stringify([sessionId, callId]));
  const [pin] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = 'connector-batch-target' AND cache_key = ${key}
      AND (expires_at IS NULL OR expires_at > now())
  `, "objects");
  const [status, fingerprint, selection, extra] = pin?.value.split(":") ?? [];
  if (status !== "approved" || !fingerprint || extra !== undefined) return undefined;
  return selectedIndices(selection, rows)?.length || undefined;
}

/** Atomically claim the target pinned before the approval opened. */
export async function consumeConnectorTarget(prefix: ConnectorPin, orgId: string, userId: string, callId: string): Promise<string | null> {
  const rows = await db.execute<{ value: string | null }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${prefix} AND cache_key = ${targetKey(orgId, userId, callId)}
    RETURNING CASE WHEN expires_at IS NULL OR expires_at > now() THEN value END AS value
  `, "objects");
  return rows[0]?.value ?? null;
}

/** Eve can recheck request policy on resume. Only a real response marks the pinned target as executable. */
export async function approveConnectorTarget(prefix: ConnectorPin, orgId: string, userId: string, callId: string, selection?: string): Promise<boolean> {
  const rows = await db.execute<{ value: string }>(sql`
    UPDATE chat_state_cache SET value = 'approved:' || value || ${selection ? ":" + selection : ""}
    WHERE key_prefix = ${prefix} AND cache_key = ${targetKey(orgId, userId, callId)}
      AND (expires_at IS NULL OR expires_at > now()) AND value NOT LIKE 'approved:%'
    RETURNING value
  `, "objects");
  return rows.length === 1;
}
