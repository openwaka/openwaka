import { customApiOverrides, db, lockCustomApi, saveCustomApiOverrides, TOOL_POLICY_MODES, type CustomApi, type ToolPolicyMode } from "@waka/db";
import { z } from "zod";
import type { agentDimensions } from "../../agent/lib/product-events";
import { captureProductEvent } from "../analytics/product-server";
import { apiMethods, defaultApiMode } from "../custom-api";
import { policyMetric, type ConnectorTool } from "./connector-tools";
import type { OrgActor } from "./org-context";

export const methodPermission = z.object({ actionId: z.enum(apiMethods), mode: z.enum(TOOL_POLICY_MODES).nullable() }).strict();
export const methodPatch = z.union([methodPermission, z.object({ updates: z.array(methodPermission).min(1).max(5) }).strict(), z.object({ resetAll: z.literal(true) }).strict()]);

/** The methods an API permits, each like a tool. */
export async function methodTools(api: Pick<CustomApi, "id" | "allowedMethods" | "baseUrl">): Promise<ConnectorTool[]> {
  const overrides = await customApiOverrides(api.id);
  return api.allowedMethods.map(method => {
    const defaultMode = defaultApiMode(method);
    const overrideMode = overrides[method] ?? null;
    return { actionId: method, name: method, description: api.baseUrl, available: true, defaultMode, overrideMode, effectiveMode: overrideMode ?? defaultMode };
  });
}

/** `reviewed` is what the approved card showed: the API's revision and, for each update, the mode it replaces. */
export async function changeMethods(actor: OrgActor, id: string, input: z.infer<typeof methodPatch>,
  dimensions: ReturnType<typeof agentDimensions> | { channel: "web" } = { channel: "web" },
  reviewed?: { revision: number; from: (ToolPolicyMode | null)[] }) {
  const updates = "resetAll" in input ? [] : "updates" in input ? input.updates : [input];
  if (new Set(updates.map(u => u.actionId)).size !== updates.length) return { error: "invalid_input", status: 400 };
  const overrides = await db.transaction(async tx => {
    const row = await lockCustomApi(tx, actor, id);
    if (!row) return null;
    if (reviewed) {
      const current = await customApiOverrides(id, tx);
      if (row.updatedAt.getTime() !== reviewed.revision || updates.some((u, i) => (current[u.actionId] ?? null) !== reviewed.from[i])) return "changed";
    }
    if (updates.some(u => !row.allowedMethods.includes(u.actionId))) return false;
    return saveCustomApiOverrides(tx, row, actor.userId, updates);
  });
  if (overrides === "changed") return { error: "changed", status: 409 };
  if (overrides === null) return { error: "not_found", status: 404 };
  if (!overrides) return { error: "unknown_tool", status: 400 };
  const orgId = actor.organizationId;
  captureProductEvent("waka_approval_policy_changed", { orgId, userId: actor.userId, source: actor.source }, {
    ...dimensions, scope: "team", mode: policyMetric(updates), entry_point: actor.source ? "chat" : "tools",
  });
  return { ok: true, overrides };
}
