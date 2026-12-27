import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Database } from "./client";
import type { ToolPolicyMode, ToolPolicyUpdate } from "./connector-tool-policy";
import { serviceToolPolicy as service } from "./schema";

type Target = Pick<typeof service.$inferSelect, "organizationId" | "source" | "targetId">;

/**
 * Callers first authorize the target. Pass their transaction to keep checks and edits together. Save the settings of a connected
 * account or a REST API through connector-tool-policy.ts or custom-api.ts, which also hold its row and stop its live Docs.
 */
export function toolPolicyStore({ organizationId, source, targetId }: Target, client: Database = db) {
  async function list(): Promise<Map<string, ToolPolicyMode>> {
    const rows = await client.query.serviceToolPolicy.findMany({ where: { organizationId, source, targetId }, orderBy: { actionId: "asc" } });
    return new Map(rows.map(row => [row.actionId, row.mode]));
  }

  async function save(updatedByUserId: string, changes: ToolPolicyUpdate[] | "resetAll") {
    if (changes === "resetAll") return deleteToolPolicies({ organizationId, source, targetIds: [targetId] }, client);
    const clear = changes.filter(row => row.mode === null).map(row => row.actionId);
    const rows = changes.flatMap(({ actionId, mode }) => mode ? [{ organizationId, source, targetId, actionId, mode, updatedByUserId }] : []);
    await client.transaction(async tx => {
      if (clear.length) await tx.delete(service).where(and(eq(service.organizationId, organizationId),
        eq(service.source, source), eq(service.targetId, targetId), inArray(service.actionId, clear)));
      if (rows.length) await tx.insert(service).values(rows).onConflictDoUpdate({
        target: [service.organizationId, service.source, service.targetId, service.actionId],
        set: { mode: sql`excluded.mode`, updatedByUserId, updatedAt: new Date() },
      });
    });
  }
  return { list, save };
}

/** Call in the transaction that deletes the targets. */
export async function deleteToolPolicies({ organizationId, source, targetIds }: Omit<Target, "targetId"> & { targetIds: string[] }, tx: Database) {
  if (targetIds.length) await tx.delete(service).where(and(eq(service.organizationId, organizationId), eq(service.source, source), inArray(service.targetId, targetIds)));
}
