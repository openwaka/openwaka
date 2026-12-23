import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Database } from "./client";
import { stopConnectionDocData } from "./doc-data-store";
import { connectionToolPolicy as policy } from "./schema";

export const TOOL_POLICY_MODES = ["off", "auto", "ask"] as const;
export type ToolPolicyMode = typeof TOOL_POLICY_MODES[number];
export type ToolPolicyUpdate = { actionId: string; mode: ToolPolicyMode | null };

export async function readConnectionToolPolicy(connectionId: string, actionIds: string | readonly string[], client: Database = db) {
  const ids = typeof actionIds === "string" ? [actionIds] : [...actionIds];
  const rows = await client.query.connectionToolPolicy.findMany({
    where: { connectionId, actionId: { in: ids } }, columns: { mode: true, actionId: true },
  });
  // Prefer the canonical action over a legacy spelling, regardless of query order.
  for (const id of ids) {
    const row = rows.find(row => row.actionId === id);
    if (row) return row.mode;
  }
  return null;
}

export async function listConnectionToolPolicies(connectionId: string, client: Database = db) {
  const rows = await client.query.connectionToolPolicy.findMany({
    where: { connectionId }, columns: { mode: true, actionId: true }, orderBy: { actionId: "asc" },
  });
  return new Map(rows.map(row => [row.actionId, row.mode]));
}

type Target = { connectionId: string; updatedByUserId: string };

export async function bulkSetConnectionToolPolicies(
  { connectionId, updates, updatedByUserId }: Target & { updates: readonly ToolPolicyUpdate[] },
  client: Database = db,
) {
  const clear = updates.filter(item => item.mode === null).map(item => item.actionId);
  const rows = updates.flatMap(({ actionId, mode }) => mode === null ? [] : [{ connectionId, updatedByUserId, actionId, mode }]);
  await client.transaction(async tx => {
    if (clear.length) await tx.delete(policy).where(and(eq(policy.connectionId, connectionId), inArray(policy.actionId, clear)));
    if (rows.length) await tx.insert(policy).values(rows).onConflictDoUpdate({
      target: [policy.connectionId, policy.actionId],
      set: { mode: sql`excluded.mode`, updatedByUserId, updatedAt: new Date() },
    });
    const stopped = rows.filter(row => row.mode !== "auto").map(row => row.actionId);
    if (stopped.length) await stopConnectionDocData(tx, connectionId, { actionIds: stopped });
  });
}

export function setConnectionToolPolicy({ connectionId, updatedByUserId, ...update }: Target & ToolPolicyUpdate, client: Database = db) {
  return bulkSetConnectionToolPolicies({ connectionId, updatedByUserId, updates: [update] }, client);
}

export async function resetConnectionToolPolicies(connectionId: string, client: Database = db) {
  await client.delete(policy).where(eq(policy.connectionId, connectionId));
}
