import { and, eq, inArray, type SQL } from "drizzle-orm";
import { db, type Database } from "./client";
import { stopConnectionDocData } from "./doc-data-store";
import { connection, serviceToolPolicy as policy } from "./schema";
import { deleteToolPolicies, toolPolicyStore } from "./service-tool-policy";

export const TOOL_POLICY_MODES = ["off", "auto", "ask"] as const;
export type ToolPolicyMode = typeof TOOL_POLICY_MODES[number];
export type ToolPolicyUpdate = { actionId: string; mode: ToolPolicyMode | null };

export async function readConnectionToolPolicy(connectionId: string, actionIds: string | readonly string[], client: Database = db) {
  const ids = typeof actionIds === "string" ? [actionIds] : [...actionIds];
  const saved = await listConnectionToolPolicies(connectionId, client, ids);
  // Prefer the canonical action over a legacy spelling, regardless of query order.
  for (const id of ids) {
    const mode = saved.get(id);
    if (mode) return mode;
  }
  return null;
}

export async function listConnectionToolPolicies(connectionId: string, client: Database = db, actionIds?: string[]) {
  // The account names its team, which leads the primary key.
  const rows = await client.select({ actionId: policy.actionId, mode: policy.mode }).from(connection).innerJoin(policy, and(
    eq(policy.organizationId, connection.organizationId), eq(policy.source, "connector"), eq(policy.targetId, connection.id),
    actionIds && inArray(policy.actionId, actionIds),
  )).where(eq(connection.id, connectionId)).orderBy(policy.actionId);
  return new Map(rows.map(row => [row.actionId, row.mode]));
}

type Target = { connectionId: string; updatedByUserId: string };

/** Holds the account's row as a foreign key would, so that its settings cannot outlive it. */
async function holdAccount(connectionId: string, tx: Database) {
  const [account] = await tx.select({ organizationId: connection.organizationId }).from(connection).where(eq(connection.id, connectionId)).for("key share");
  if (!account) throw new Error("The connected account no longer exists.");
  return account.organizationId;
}

export async function bulkSetConnectionToolPolicies(
  { connectionId, updates, updatedByUserId }: Target & { updates: readonly ToolPolicyUpdate[] },
  client: Database = db,
) {
  await client.transaction(async tx => {
    const organizationId = await holdAccount(connectionId, tx);
    await toolPolicyStore({ organizationId, source: "connector", targetId: connectionId }, tx).save(updatedByUserId, [...updates]);
    const stopped = updates.filter(row => row.mode && row.mode !== "auto").map(row => row.actionId);
    if (stopped.length) await stopConnectionDocData(tx, connectionId, { actionIds: stopped });
  });
}

export function setConnectionToolPolicy({ connectionId, updatedByUserId, ...update }: Target & ToolPolicyUpdate, client: Database = db) {
  return bulkSetConnectionToolPolicies({ connectionId, updatedByUserId, updates: [update] }, client);
}

export async function resetConnectionToolPolicies(connectionId: string, client: Database = db) {
  await client.transaction(async tx => {
    await deleteToolPolicies({ organizationId: await holdAccount(connectionId, tx), source: "connector", targetIds: [connectionId] }, tx);
  });
}

/** Delete accounts together with the settings of their tools. Returns how many matched. */
export async function deleteConnections(where: SQL | undefined, client: Database = db): Promise<number> {
  if (!where) throw new Error("Refusing to delete every connected account");
  return client.transaction(async tx => {
    const removed = await tx.delete(connection).where(where).returning({ id: connection.id, organizationId: connection.organizationId });
    const targetIds = removed.map(row => row.id);
    for (const organizationId of new Set(removed.map(row => row.organizationId))) await deleteToolPolicies({ organizationId, source: "connector", targetIds }, tx);
    return removed.length;
  });
}
