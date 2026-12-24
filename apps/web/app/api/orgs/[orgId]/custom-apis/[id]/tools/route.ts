import { customApiOverrides, db } from "@waka/db";
import { changeMethods, methodPatch } from "@/lib/api/custom-api-permissions";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { defaultApiMode } from "@/lib/custom-api";

type Params = { params: Promise<{ orgId: string; id: string }> };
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
  const parsed = methodPatch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, 400);
  const result = await changeMethods(ctx.actor, id, parsed.data);
  return "error" in result ? json({ error: result.error }, result.status) : json(result);
}
