import { and, eq } from "drizzle-orm";
import { db, tables } from "@waka/db";
import { captureConversion } from "@/lib/analytics/server";
import { apiView, editCustomApi } from "@/lib/api/custom-api-config";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { externalChannelsOffered } from "@/lib/teams-config";

type Params = { params: Promise<{ orgId: string; id: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const row = await db.query.customApi.findFirst({ where: { id, organizationId: orgId } });
  if (!row) return json({ error: "not_found" }, 404);
  const externalPermissionsEnabled = await externalChannelsOffered(orgId);
  return json({ api: apiView(row), canManage: isOrgAdminRole(ctx.actor.role), externalPermissionsEnabled });
}

export async function PATCH(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await editCustomApi(ctx.actor, id, await request.json().catch(() => null));
  if ("error" in result) return json({ error: result.error }, result.status);
  return json({ api: apiView(result.api) });
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const { customApi } = tables;
  const [row] = await db.delete(customApi).where(and(eq(customApi.id, id), eq(customApi.organizationId, orgId)))
    .returning({ connected: customApi.credentialsSealed });
  if (!row) return json({ error: "not_found" }, 404);
  if (row.connected) captureConversion("waka_connector_disconnected", ctx.actor.userId, undefined, { org_id: orgId, connector: "custom_api", scope: "team" });
  return json({ ok: true });
}
