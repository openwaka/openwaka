import { db, ownApis } from "@waka/db";
import type { CustomApiList } from "@waka/protocol/api";
import { apiView, createCustomApi } from "@/lib/api/custom-api-config";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { isMemberCustomToolsAllowed } from "@/lib/api/team-settings";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const viewerMemberId = ctx.actor.memberId;
  const isAdmin = isOrgAdminRole(ctx.actor.role);
  const [rows, allowMemberCustomTools] = await Promise.all([
    db.query.customApi.findMany({
      where: {
        ...ownApis,
        organizationId: orgId,
        ...(viewerMemberId ? { OR: [{ ownerMemberId: { isNull: true } }, { ownerMemberId: viewerMemberId }] } : { ownerMemberId: { isNull: true } }),
      },
      orderBy: { name: "asc" },
    }),
    isMemberCustomToolsAllowed(orgId),
  ]);
  const response = {
    canManage: isAdmin,
    canAddPersonal: allowMemberCustomTools,
    allowMemberCustomTools,
    apis: rows.map(row => apiView(row, { isAdmin, viewerMemberId, allowMemberCustomTools })),
  };
  return json(response satisfies CustomApiList);
}

export async function POST(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await createCustomApi(ctx.actor, await request.json().catch(() => null), "console");
  if ("error" in result) return json({ error: result.error }, result.status);
  return json({ api: result.api }, 201);
}
