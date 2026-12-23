import { customApiOverrides, db, lockCustomApi, saveCustomApiOverrides, TOOL_POLICY_MODES } from "@waka/db";
import { z } from "zod";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { policyMetric } from "@/lib/api/connector-tools";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { apiMethods, defaultApiMode } from "@/lib/custom-api";

type Params = { params: Promise<{ orgId: string; id: string }> };
const update = z.object({ actionId: z.enum(apiMethods), mode: z.enum(TOOL_POLICY_MODES).nullable() }).strict();
const patch = z.union([update, z.object({ updates: z.array(update).min(1).max(5) }).strict(), z.object({ resetAll: z.literal(true) }).strict()]);

export async function GET(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const api = await db.query.customApi.findFirst({ where: { organizationId: orgId, id } });
  if (!api) return json({ error: "not_found" }, 404);
  const overrides = await customApiOverrides(id);
  const tools = api.allowedMethods.map(method => {
    const defaultMode = defaultApiMode(method);
    const overrideMode = overrides[method] ?? null;
    return { actionId: method, name: method, description: api.baseUrl, available: true, defaultMode, overrideMode, effectiveMode: overrideMode ?? defaultMode };
  });
  return json({ canManage: isOrgAdminRole(ctx.actor.role), tools });
}

export async function PATCH(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsed = patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, 400);
  const input = parsed.data;
  const updates = "resetAll" in input ? [] : "updates" in input ? input.updates : [input];
  if (new Set(updates.map(u => u.actionId)).size !== updates.length) return json({ error: "invalid_input" }, 400);
  const overrides = await db.transaction(async tx => {
    const row = await lockCustomApi(tx, ctx.actor, id);
    if (!row) return null;
    if (updates.some(u => !row.allowedMethods.includes(u.actionId))) return false;
    return saveCustomApiOverrides(tx, id, ctx.actor.userId, updates);
  });
  if (overrides === null) return json({ error: "not_found" }, 404);
  if (!overrides) return json({ error: "unknown_tool" }, 400);
  captureProductEvent("waka_approval_policy_changed", { orgId, userId: ctx.actor.userId }, {
    channel: "web", scope: "team", mode: policyMetric(updates), entry_point: "tools",
  });
  return json({ ok: true, overrides });
}
