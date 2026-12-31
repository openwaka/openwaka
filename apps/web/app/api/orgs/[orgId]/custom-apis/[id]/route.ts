import { db, deleteCustomApi, ownApis } from "@waka/db";
import { captureConversion } from "@/lib/analytics/server";
import { apiView, editCustomApi } from "@/lib/api/custom-api-config";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { isMemberCustomToolsAllowed } from "@/lib/api/team-settings";
import { externalChannelsOffered } from "@/lib/teams-config";

type Params = { params: Promise<{ orgId: string; id: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const viewerMemberId = ctx.actor.memberId;
  const isAdmin = isOrgAdminRole(ctx.actor.role);
  const [row, externalPermissionsEnabled, allowMemberCustomTools] = await Promise.all([
    db.query.customApi.findFirst({
      where: {
        ...ownApis,
        id,
        organizationId: orgId,
        ...(viewerMemberId ? { OR: [{ ownerMemberId: { isNull: true } }, { ownerMemberId: viewerMemberId }] } : { ownerMemberId: { isNull: true } }),
      },
    }),
    externalChannelsOffered(orgId),
    isMemberCustomToolsAllowed(orgId),
  ]);
  if (!row) return json({ error: "not_found" }, 404);
  const view = apiView(row, { isAdmin, viewerMemberId, allowMemberCustomTools });
  return json({ api: view, canManage: view.canManage, externalPermissionsEnabled, allowMemberCustomTools });
}

export async function PATCH(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await editCustomApi(ctx.actor, id, await request.json().catch(() => null));
  if ("error" in result) return json({ error: result.error }, result.status);
  const allowMemberCustomTools = await isMemberCustomToolsAllowed(orgId);
  return json({
    api: apiView(result.api, { isAdmin: isOrgAdminRole(ctx.actor.role), viewerMemberId: ctx.actor.memberId, allowMemberCustomTools }),
  });
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const viewerMemberId = ctx.actor.memberId;
  const existing = await db.query.customApi.findFirst({
    where: {
      ...ownApis,
      id,
      organizationId: orgId,
      ...(viewerMemberId ? { OR: [{ ownerMemberId: { isNull: true } }, { ownerMemberId: viewerMemberId }] } : { ownerMemberId: { isNull: true } }),
    },
    columns: { id: true, ownerMemberId: true },
  });
  if (!existing) return json({ error: "not_found" }, 404);
  if (!existing.ownerMemberId && !isOrgAdminRole(ctx.actor.role)) return json({ error: "forbidden_role" }, 403);
  const row = await deleteCustomApi(orgId, id, { userId: ctx.actor.userId });
  if (!row) return json({ error: "not_found" }, 404);
  if (row.credentialsSealed) {
    captureConversion("waka_connector_disconnected", ctx.actor.userId, undefined, {
      org_id: orgId, connector: "custom_api", scope: row.ownerMemberId ? "personal" : "team",
    });
  }
  return json({ ok: true });
}
