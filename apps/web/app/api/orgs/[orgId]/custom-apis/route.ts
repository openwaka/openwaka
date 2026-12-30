import { db, ownApis } from "@waka/db";
import type { CustomApiList } from "@waka/protocol/api";
import { apiView, createCustomApi } from "@/lib/api/custom-api-config";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const rows = await db.query.customApi.findMany({ where: { ...ownApis, organizationId: orgId }, orderBy: { name: "asc" } });
  return json({ canManage: isOrgAdminRole(ctx.actor.role), apis: rows.map(apiView) } satisfies CustomApiList);
}

export async function POST(request: Request, { params }: Params) {
  const ctx = await requireOrgAdmin(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await createCustomApi(ctx.actor, await request.json().catch(() => null), "console");
  if ("error" in result) return json({ error: result.error }, result.status);
  return json({ api: result.api }, 201);
}
