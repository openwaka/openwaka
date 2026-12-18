import { db, startTeamsBinding, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { captureConversion } from "@/lib/analytics/server";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { readTeamsSettings } from "@/lib/teams-config";
import { disconnectTeamsConnection, invalidateTeamsConnections, teamsConnectionForOrg, type TeamsConnection } from "@/lib/teams-connection";

type Params = { params: Promise<{ orgId: string }> };

function installLinks(orgId: string, config: ReturnType<typeof readTeamsSettings>) {
  return {
    manifestUrl: config ? `/api/orgs/${encodeURIComponent(orgId)}/channels/teams/manifest` : null,
    storeInstallUrl: config?.storeAppId ? `https://teams.microsoft.com/l/app/${encodeURIComponent(config.storeAppId)}` : null,
  };
}

function status(orgId: string, connection: TeamsConnection | null, canManage: boolean) {
  const config = readTeamsSettings();
  return json({
    configured: !!config,
    connected: !!connection,
    tenantName: connection?.tenantName ?? null,
    connectedAt: connection?.updatedAt.toISOString() ?? null,
    canManage,
    allowTeamAccountsInChannels: connection?.allowTeamAccountsInChannels ?? true,
    allowExternalChannels: connection?.allowExternalChannels ?? true,
    openUrl: connection && config ? `https://teams.microsoft.com/l/chat/0/0?users=28:${encodeURIComponent(config.appId)}` : null,
    ...installLinks(orgId, canManage ? config : null),
  });
}

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return status(orgId, await teamsConnectionForOrg(orgId), isOrgAdminRole(ctx.actor.role));
}

export async function POST(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const config = readTeamsSettings();
  if (!config) return json({ error: "teams_not_configured" }, 503);
  const binding = await startTeamsBinding(orgId, ctx.actor.userId);
  return Response.json({ ...binding, ...installLinks(orgId, config) }, { headers: { "Cache-Control": "no-store" } });
}

const settings = z.object({
  allowTeamAccountsInChannels: z.boolean().optional(),
  allowExternalChannels: z.boolean().optional(),
}).strict().refine(value => Object.keys(value).length > 0);

export async function PATCH(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsed = settings.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const table = tables.teamsConnection;
  // Keep the installation date displayed on the card.
  const [row] = await db.update(table).set({ ...parsed.data, updatedAt: table.updatedAt })
    .where(eq(table.organizationId, orgId)).returning();
  if (!row) return json({ error: "teams_not_connected" }, 404);
  invalidateTeamsConnections();
  return status(orgId, row, true);
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (await disconnectTeamsConnection(orgId)) {
    captureConversion("waka_channel_disconnected", ctx.actor.userId, undefined, { org_id: orgId, channel: "teams" });
  }
  return status(orgId, null, true);
}
