import { db, ownApis } from "@waka/db";
import { changeMethods, methodPatch, methodTools } from "@/lib/api/custom-api-permissions";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";

type Params = { params: Promise<{ orgId: string; id: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const viewerMemberId = ctx.actor.memberId;
  const api = await db.query.customApi.findFirst({
    where: {
      ...ownApis,
      organizationId: orgId,
      id,
      ...(viewerMemberId ? { OR: [{ ownerMemberId: { isNull: true } }, { ownerMemberId: viewerMemberId }] } : { ownerMemberId: { isNull: true } }),
    },
  });
  if (!api) return json({ error: "not_found" }, 404);
  const canManage = api.ownerMemberId ? Boolean(viewerMemberId && api.ownerMemberId === viewerMemberId) : isOrgAdminRole(ctx.actor.role);
  return json({ canManage, tools: await methodTools(api) });
}

export async function PATCH(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const viewerMemberId = ctx.actor.memberId;
  const existing = await db.query.customApi.findFirst({
    where: {
      ...ownApis,
      organizationId: orgId,
      id,
      ...(viewerMemberId ? { OR: [{ ownerMemberId: { isNull: true } }, { ownerMemberId: viewerMemberId }] } : { ownerMemberId: { isNull: true } }),
    },
    columns: { id: true, ownerMemberId: true },
  });
  if (!existing) return json({ error: "not_found" }, 404);
  if (!existing.ownerMemberId && !isOrgAdminRole(ctx.actor.role)) return json({ error: "forbidden_role" }, 403);
  const parsed = methodPatch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, 400);
  const result = await changeMethods(ctx.actor, id, parsed.data);
  return "error" in result ? json({ error: result.error }, result.status) : json(result);
}
