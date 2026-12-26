import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Database } from "./client";
import {
  bulkSetConnectionToolPolicies, listConnectionToolPolicies, resetConnectionToolPolicies,
  type ToolPolicyMode, type ToolPolicyUpdate,
} from "./connector-tool-policy";
import { customApiOverrides, saveCustomApiOverrides } from "./custom-api";
import { serviceToolPolicy as service, mcpServerToolPolicy as mcp } from "./schema";

type Target = Pick<typeof service.$inferSelect, "organizationId" | "source" | "targetId">
  | { connectionId: string } | { mcpServerId: string } | { customApiId: string };

/** Callers first authorize the target. Pass their transaction to keep checks and edits together. */
export function toolPolicyStore(target: Target, client: Database = db) {
  async function list(): Promise<Map<string, ToolPolicyMode>> {
    if ("connectionId" in target) return listConnectionToolPolicies(target.connectionId, client);
    if ("customApiId" in target) return new Map(Object.entries(await customApiOverrides(target.customApiId, client)));
    if ("mcpServerId" in target) {
      const rows = await client.query.mcpServerToolPolicy.findMany({ where: target });
      return new Map(rows.map(row => [row.toolName, row.mode]));
    }
    const { organizationId, source, targetId } = target;
    const rows = await client.query.serviceToolPolicy.findMany({ where: { organizationId, source, targetId } });
    return new Map(rows.map(row => [row.actionId, row.mode]));
  }

  async function save(updatedByUserId: string, changes: ToolPolicyUpdate[] | "resetAll") {
    const updates = changes === "resetAll" ? [] : changes;
    if (!updates.length && changes !== "resetAll") return;
    if ("connectionId" in target) {
      if (!updates.length) return resetConnectionToolPolicies(target.connectionId, client);
      return bulkSetConnectionToolPolicies({ connectionId: target.connectionId, updatedByUserId, updates }, client);
    }
    await client.transaction(async tx => {
      if ("customApiId" in target) {
        await saveCustomApiOverrides(tx, target.customApiId, updatedByUserId, updates);
        return;
      }
      const clear = updates.filter(row => row.mode === null).map(row => row.actionId);
      const rows = updates.flatMap(({ actionId, mode }) => mode ? [{ actionId, mode, updatedByUserId }] : []);
      const set = { mode: sql`excluded.mode`, updatedByUserId, updatedAt: new Date() };
      if ("mcpServerId" in target) {
        const { mcpServerId } = target;
        if (!updates.length || clear.length) await tx.delete(mcp).where(and(eq(mcp.mcpServerId, mcpServerId),
          clear.length ? inArray(mcp.toolName, clear) : undefined));
        if (rows.length) await tx.insert(mcp).values(rows.map(({ actionId, ...row }) => ({ ...row, mcpServerId, toolName: actionId })))
          .onConflictDoUpdate({ target: [mcp.mcpServerId, mcp.toolName], set });
        return;
      }
      const { organizationId, source, targetId } = target;
      if (!updates.length || clear.length) await tx.delete(service).where(and(eq(service.organizationId, organizationId),
        eq(service.source, source), eq(service.targetId, targetId), clear.length ? inArray(service.actionId, clear) : undefined));
      if (rows.length) await tx.insert(service).values(rows.map(row => ({ ...row, organizationId, source, targetId })))
        .onConflictDoUpdate({ target: [service.organizationId, service.source, service.targetId, service.actionId], set });
    });
  }
  return { list, save };
}
