import { TOOL_POLICY_MODES } from "@waka/db";
import { z } from "zod";
import { connectorActionId } from "@/agent/lib/connector-batch";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { policyMetric } from "@/lib/api/connector-tools";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { serviceTools, saveServiceTools, validChanges, type ServiceTarget } from "@/lib/api/service-tools";
import { isUnifiedIntegrationsEnabled } from "@/lib/feature-flags";

type Context = { params: Promise<{ orgId: string; source: string; targetId: string }> };
const update = z.object({ actionId: connectorActionId, mode: z.enum(TOOL_POLICY_MODES).nullable() }).strict();
const patch = z.union([update, z.object({ updates: z.array(update).min(1).max(500) }).strict(), z.object({ resetAll: z.literal(true) }).strict()]);

async function access(request: Request, { params }: Context, write: boolean) {
  const { orgId, source, targetId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if ((source !== "social" && source !== "ads") || !await isUnifiedIntegrationsEnabled(orgId)) return json({ error: "not_found" }, 404);
  const canManage = isOrgAdminRole(ctx.actor.role);
  if (write && !canManage) return json({ error: "forbidden_role" }, 403);
  const target: ServiceTarget = { organizationId: orgId, source, targetId };
  try {
    const state = await serviceTools(target, request.signal);
    if (!state) return json({ error: "not_found" }, 404);
    return { target, tools: state.tools, canManage, userId: ctx.actor.userId };
  } catch {
    return json({ error: "catalog_unavailable" }, 502);
  }
}

export async function GET(request: Request, context: Context) {
  const result = await access(request, context, false);
  return result instanceof Response ? result : json({ canManage: result.canManage, tools: result.tools });
}

export async function PATCH(request: Request, context: Context) {
  const result = await access(request, context, true);
  if (result instanceof Response) return result;
  const { target, tools, userId } = result;
  const parsed = patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, 400);
  const data = parsed.data;
  const updates = "resetAll" in data ? [] : "updates" in data ? data.updates : [data];
  if (!validChanges(tools, updates)) return json({ error: "invalid_input" }, 400);
  const overrides = await saveServiceTools(target, userId, updates);
  if (!overrides) return json({ error: "forbidden_role" }, 403);
  captureProductEvent("waka_approval_policy_changed", { userId, orgId: target.organizationId }, {
    channel: "web", scope: "team", mode: policyMetric(updates), entry_point: "tools",
  });
  return json({ ok: true, overrides });
}
