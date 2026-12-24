import { db } from "@waka/db";
import { z } from "zod";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { disconnectSlack } from "@/lib/api/slack-oauth";
import { slackConfigured } from "@/lib/chat-apps";
import { isSlackExternalPermissionsEnabled } from "@/lib/feature-flags";
import { saveSlackTeamAccounts, slackOpenUrl } from "@/lib/slack-connection";

type Params = { params: Promise<{ orgId: string }> };
const statusFields = { allowTeamAccountsInChannels: true, allowExternalChannels: true, slackTeamId: true, slackTeamName: true, appId: true, updatedAt: true } as const;

async function connectionStatus(
  orgId: string,
  connection: { allowTeamAccountsInChannels: boolean; allowExternalChannels: boolean; slackTeamId: string; slackTeamName: string; appId: string; updatedAt: Date } | null,
  canManage: boolean,
) {
  const configured = slackConfigured();
  return json({
    configured,
    externalPermissionsEnabled: await isSlackExternalPermissionsEnabled({ team: { id: orgId } }),
    allowTeamAccountsInChannels: connection?.allowTeamAccountsInChannels ?? true,
    allowExternalChannels: connection?.allowExternalChannels ?? true,
    connected: Boolean(connection),
    workspaceName: connection?.slackTeamName ?? null,
    connectedAt: connection?.updatedAt.toISOString() ?? null,
    canManage,
    installUrl: configured && canManage ? `/api/orgs/${encodeURIComponent(orgId)}/channels/slack/install` : null,
    openUrl: slackOpenUrl(connection),
  });
}

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId: ctx.actor.organizationId }, columns: statusFields }).then((row) => row ?? null);
  return connectionStatus(orgId, connection, isOrgAdminRole(ctx.actor.role));
}

const settings = z.object({ allowTeamAccountsInChannels: z.boolean() }).strict();

export async function PATCH(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsed = settings.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const row = await saveSlackTeamAccounts(ctx.actor, parsed.data.allowTeamAccountsInChannels);
  if (!row) return json({ error: "slack_not_connected" }, 404);
  return connectionStatus(orgId, row, true);
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  await disconnectSlack(ctx.actor);
  return connectionStatus(orgId, null, true);
}
