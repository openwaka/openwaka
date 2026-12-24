import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { clearOrgSlackReviews } from "@/agent/lib/slack-external-review";
import { captureConversion } from "@/lib/analytics/server";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { uninstallSlack } from "@/lib/api/slack-oauth";
import { slackConfigured } from "@/lib/chat-apps";
import { isSlackExternalPermissionsEnabled } from "@/lib/feature-flags";
import { invalidateSlackConnections, saveSlackTeamAccounts, slackOpenUrl } from "@/lib/slack-connection";
import { forgetSlackWorkspace } from "@/lib/slack-purge";

type Params = { params: Promise<{ orgId: string }> };

async function connectionStatus(orgId: string, canManage: boolean) {
  const connection = await db.query.slackConnection.findFirst({
    where: { organizationId: orgId },
    columns: {
      allowTeamAccountsInChannels: true, allowExternalChannels: true, replyWithoutMention: true,
      slackTeamId: true, slackTeamName: true, appId: true, updatedAt: true,
    },
    with: { createdBy: { columns: { name: true } } },
  }) ?? null;
  const configured = slackConfigured();
  return json({
    configured,
    externalPermissionsEnabled: await isSlackExternalPermissionsEnabled({ team: { id: orgId } }),
    allowTeamAccountsInChannels: connection?.allowTeamAccountsInChannels ?? true,
    allowExternalChannels: connection?.allowExternalChannels ?? true,
    replyWithoutMention: connection?.replyWithoutMention ?? false,
    connected: Boolean(connection),
    workspaceName: connection?.slackTeamName ?? null,
    connectedAt: connection?.updatedAt.toISOString() ?? null,
    createdBy: canManage ? connection?.createdBy?.name ?? null : null,
    canManage,
    installUrl: configured && canManage ? `/api/orgs/${encodeURIComponent(orgId)}/channels/slack/install` : null,
    openUrl: slackOpenUrl(connection),
  });
}

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return connectionStatus(ctx.actor.organizationId, isOrgAdminRole(ctx.actor.role));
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
  return connectionStatus(ctx.actor.organizationId, true);
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const removed = await db.transaction(async tx => {
    const [row] = await tx.delete(tables.slackConnection)
      .where(eq(tables.slackConnection.organizationId, ctx.actor.organizationId)).returning();
    if (row) await forgetSlackWorkspace(row, tx);
    return row;
  });
  invalidateSlackConnections();
  if (removed) {
    await clearOrgSlackReviews(removed.organizationId).catch(() => {});
    captureConversion("waka_channel_disconnected", ctx.actor.userId, undefined, { org_id: ctx.actor.organizationId, channel: "slack" });
    await uninstallSlack(removed.botTokenSealed);
  }
  return connectionStatus(ctx.actor.organizationId, true);
}
