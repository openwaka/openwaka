import { and, eq } from "drizzle-orm";
import { db, hasDatabaseError, lockCustomApi, tables, updateCustomApi } from "@waka/db";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { captureConversion } from "@/lib/analytics/server";
import { apiView, connected, normalizeConfig, patchSchema, sealCredentials } from "@/lib/api/custom-api-config";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { isSlackExternalPermissionsEnabled } from "@/lib/feature-flags";

type Params = { params: Promise<{ orgId: string; id: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const row = await db.query.customApi.findFirst({ where: { id, organizationId: orgId } });
  if (!row) return json({ error: "not_found" }, 404);
  const externalPermissionsEnabled = await isSlackExternalPermissionsEnabled({ team: { id: orgId } });
  return json({ api: apiView(row), canManage: isOrgAdminRole(ctx.actor.role), externalPermissionsEnabled });
}

export async function PATCH(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !Object.keys(parsed.data).length) return json({ error: "invalid_input" }, 400);
  const { enabled, allowExternalChannels, credentials, ...fields } = parsed.data;
  if (allowExternalChannels && !await isSlackExternalPermissionsEnabled({ team: { id: orgId } })) {
    return json({ error: "forbidden_role" }, 403);
  }
  const before = await db.query.customApi.findFirst({ where: { id, organizationId: orgId } });
  if (!before) return json({ error: "not_found" }, 404);
  // Disable and revoke access even if the remote hostname is no longer resolvable.
  const editing = Object.keys(fields).length > 0 || !!credentials || enabled === true;
  const config = editing ? await normalizeConfig({
    name: fields.name ?? before.name, baseUrl: fields.baseUrl ?? before.baseUrl, authType: fields.authType ?? before.authType,
    authMeta: fields.authMeta ?? (fields.authType && fields.authType !== before.authType ? {} : before.authMeta),
    allowedMethods: fields.allowedMethods ?? before.allowedMethods as NonNullable<typeof fields.allowedMethods>,
    docsUrl: fields.docsUrl === undefined ? before.docsUrl : fields.docsUrl,
  }) : null;
  if (editing && !config) return json({ error: "invalid_url_or_auth" }, 400);
  const changed = config && (config.authType !== before.authType || config.baseUrl !== before.baseUrl ||
    Object.entries(config.authMeta).some(([key, value]) => before.authMeta[key] !== value));
  const replacement = sealCredentials(config?.authType ?? before.authType, credentials);
  if (!replacement && (changed || credentials?.secret || credentials?.username || (!before.credentialsSealed && Object.keys(fields).length))) {
    return json({ error: "auth_required" }, 400);
  }
  try {
    const row = await db.transaction(async tx => {
      const current = await lockCustomApi(tx, ctx.actor, id);
      if (!current || current.updatedAt.getTime() !== before.updatedAt.getTime()) return null;
      return updateCustomApi(tx, current, {
        ...config, enabled, allowExternalChannels,
        ...(replacement && { credentialsSealed: replacement, ...(current.setupTokenHash && !current.setupTokenConsumedAt && { setupTokenConsumedAt: new Date() }) }),
      });
    });
    if (!row) return json({ error: "conflict" }, 409);
    if (!before.credentialsSealed && replacement) connected(ctx.actor, row.authType);
    if (row.allowExternalChannels !== before.allowExternalChannels) {
      captureProductEvent("waka_connection_scope_changed", { orgId, userId: ctx.actor.userId }, {
        kind: "custom_api", scope: "team", external_access: row.allowExternalChannels,
      });
    }
    return json({ api: apiView(row) });
  } catch (error) {
    if (hasDatabaseError(error, "23505")) return json({ error: "name_taken" }, 409);
    throw error;
  }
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
