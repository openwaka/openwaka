import { captureProductEvent } from "@/lib/analytics/product-server";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { clearSlackThreadCache } from "@/agent/lib/slack-thread-cache";
import { captureConversion } from "@/lib/analytics/server";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { uninstallSlack } from "@/lib/api/slack-oauth";
import { slackConfigured } from "@/lib/chat-apps";
import { isSlackExternalPermissionsEnabled } from "@/lib/feature-flags";
import { invalidateSlackConnections } from "@/lib/slack-connection";

type Params = { params: Promise<{ orgId: string }> };
const statusFields = { allowTeamAccountsInChannels: true, allowExternalChannels: true, slackTeamId: true, slackTeamName: true, appId: true, updatedAt: true } as const;

function slackOpenUrl(connection: { slackTeamId: string; appId: string } | null) {
  if (!connection) return null;
  const app = connection.appId.trim();
  const team = connection.slackTeamId.trim();
  if (!app || !team) return null;
  return `https://slack.com/app_redirect?${new URLSearchParams({ app, team })}`;
}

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
  const connection = tables.slackConnection;
  // updatedAt is the installation timestamp used to reject stale uninstall events.
  const [row] = await db.update(connection).set({ ...parsed.data, updatedAt: connection.updatedAt })
    .where(eq(connection.organizationId, ctx.actor.organizationId)).returning();
  if (!row) return json({ error: "slack_not_connected" }, 404);
  captureProductEvent("waka_channel_policy_changed", { userId: ctx.actor.userId, orgId: ctx.actor.organizationId }, {
    channel: "slack", policy_kind: "team_accounts", enabled: row.allowTeamAccountsInChannels,
  });
  invalidateSlackConnections();
  return connectionStatus(orgId, row, true);
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const removed = await db.transaction(async tx => {
    const [row] = await tx.delete(tables.slackConnection)
      .where(eq(tables.slackConnection.organizationId, ctx.actor.organizationId))
      .returning({ id: tables.slackConnection.id, botTokenSealed: tables.slackConnection.botTokenSealed });
    await tx.delete(tables.slackChannelPolicy).where(eq(tables.slackChannelPolicy.organizationId, ctx.actor.organizationId));
    if (row) await clearSlackThreadCache(row.id, tx);
    return row;
  });
  invalidateSlackConnections();
  if (removed) {
    captureConversion("waka_channel_disconnected", ctx.actor.userId, undefined, { org_id: ctx.actor.organizationId, channel: "slack" });
    await uninstallSlack(removed.botTokenSealed);
  }
  return connectionStatus(orgId, null, true);
}
