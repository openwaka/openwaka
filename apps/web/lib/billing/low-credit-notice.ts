import { db, readCreditBalance, USAGE_ALERT_PREFIX } from "@waka/db";
import { sql } from "drizzle-orm";

/** Outlives any monthly billing period, so a period's marker is still there when the period ends. */
const USAGE_ALERT_TTL_DAYS = 90;

/** True for the first alert at this level in the team's billing period. A new period has a new key. */
export async function claimUsageAlert(organizationId: string, { periodKey, level }: { periodKey: string; level: number }) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${USAGE_ALERT_PREFIX} AND expires_at <= now()`);
  const claimed = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${USAGE_ALERT_PREFIX}, ${[organizationId, periodKey, level].join(":")}, '1', now() + ${USAGE_ALERT_TTL_DAYS} * interval '1 day')
    ON CONFLICT DO NOTHING RETURNING cache_key
  `, "objects");
  return claimed.length === 1;
}

/**
 * `low`: usage crossed 70% or 90% and no automatic top-up refills the balance. `capped`: automatic top-up stopped at
 * its billing-period limit.
 */
export type LowCreditKind = "low" | "capped";
type Held = { kind: LowCreditKind; balanceMicros: string; turn?: string };
export type HeldLowCreditNotice = { kind: LowCreditKind; balance: bigint; value: string; turn?: string };

// One row per team in chat_state_cache: the latest warning replaces an earlier one, and it expires on its own.
const KEY_PREFIX = "low-credit-notice";
const TTL_MS = 7 * 24 * 60 * 60_000;

/** Keep a low-credit warning for the next admin who finishes a direct chat with Waka, with the balance at this moment. */
export async function holdLowCreditNotice(organizationId: string, kind: LowCreditKind, snapshot?: bigint) {
  const balance = snapshot ?? await readCreditBalance(organizationId);
  if (balance <= BigInt(0)) return;
  const value: Held = { kind, balanceMicros: balance.toString() };
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at, updated_at)
    VALUES (${KEY_PREFIX}, ${organizationId}, ${JSON.stringify(value)}, now() + (${TTL_MS} * interval '1 millisecond'), now())
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, updated_at = now()
  `);
}

/** A delivered alert supersedes an earlier warning that was still waiting for a chat. */
export async function clearLowCreditNotice(organizationId: string, before: Date) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${KEY_PREFIX} AND cache_key = ${organizationId}
    AND updated_at <= ${before.toISOString()} AND NOT (value::jsonb ? 'turn')`);
}

function parse(value: string): Held | null {
  try {
    const held = JSON.parse(value) as Partial<Held>;
    if ((held.kind !== "low" && held.kind !== "capped") || typeof held.balanceMicros !== "string" || !/^\d+$/.test(held.balanceMicros)) return null;
    return { kind: held.kind, balanceMicros: held.balanceMicros, ...(typeof held.turn === "string" && { turn: held.turn }) };
  } catch {
    return null;
  }
}

/**
 * The team's held warning with the current balance, unless another turn has claimed it or the balance is zero. Credits
 * added since it was held make it stale: it is deleted and nothing is returned.
 */
export async function readLowCreditNotice(organizationId: string, turn: string): Promise<HeldLowCreditNotice | null> {
  const [row] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = ${KEY_PREFIX} AND cache_key = ${organizationId} AND expires_at > now()
  `, "objects");
  const held = row && parse(row.value);
  if (!row || !held || (held.turn !== undefined && held.turn !== turn)) return null;
  const balance = await readCreditBalance(organizationId);
  if (balance > BigInt(held.balanceMicros)) {
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${KEY_PREFIX} AND cache_key = ${organizationId} AND value = ${row.value}`);
    return null;
  }
  return balance > BigInt(0) ? { kind: held.kind, balance, value: row.value, turn: held.turn } : null;
}

/**
 * Claim a warning from readLowCreditNotice for one turn. The same turn may claim it again, even at the same moment: web
 * chat renders a reply both live and in history. False when another turn claimed it first or a newer warning replaced it.
 */
export async function claimLowCreditNotice(organizationId: string, held: HeldLowCreditNotice, turn: string): Promise<boolean> {
  if (held.turn === turn) return true;
  const claimed = JSON.stringify({ ...(JSON.parse(held.value) as Held), turn });
  const rows = await db.execute(sql`
    UPDATE chat_state_cache SET value = ${claimed}, updated_at = now()
    WHERE key_prefix = ${KEY_PREFIX} AND cache_key = ${organizationId} AND value IN (${held.value}, ${claimed})
    RETURNING 1
  `, "objects");
  return rows.length === 1;
}
