import { customApiOverrides, db, lockCustomApi, saveCustomApiOverrides, TOOL_POLICY_MODES, type ToolPolicyMode } from "@waka/db";
import { z } from "zod";
import type { agentDimensions } from "../../agent/lib/product-events";
import { captureProductEvent } from "../analytics/product-server";
import { apiMethods } from "../custom-api";
import { policyMetric } from "./connector-tools";
import type { OrgActor } from "./org-context";

export const methodPermission = z.object({ actionId: z.enum(apiMethods), mode: z.enum(TOOL_POLICY_MODES).nullable() }).strict();
export const methodPatch = z.union([methodPermission, z.object({ updates: z.array(methodPermission).min(1).max(5) }).strict(), z.object({ resetAll: z.literal(true) }).strict()]);

export async function changeMethods(actor: OrgActor, id: string, input: z.infer<typeof methodPatch>,
  dimensions: ReturnType<typeof agentDimensions> | { channel: "web" } = { channel: "web" },
  reviewed?: { revision: number; from: ToolPolicyMode | null }) {
  const updates = "resetAll" in input ? [] : "updates" in input ? input.updates : [input];
  if (new Set(updates.map(u => u.actionId)).size !== updates.length) return { error: "invalid_input", status: 400 };
  const overrides = await db.transaction(async tx => {
    const row = await lockCustomApi(tx, actor, id);
    if (!row) return null;
    if (reviewed && (row.updatedAt.getTime() !== reviewed.revision || ((await customApiOverrides(id, tx))[updates[0]!.actionId] ?? null) !== reviewed.from)) return "changed";
    if (updates.some(u => !row.allowedMethods.includes(u.actionId))) return false;
    return saveCustomApiOverrides(tx, id, actor.userId, updates);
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
