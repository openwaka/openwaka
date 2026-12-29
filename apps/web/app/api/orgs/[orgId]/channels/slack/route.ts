import { db } from "@waka/db";
import { z } from "zod";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { disconnectSlack } from "@/lib/api/slack-oauth";
import { slackConfigured } from "@/lib/chat-apps";
import { isSlackExternalPermissionsEnabled } from "@/lib/feature-flags";
import { saveSlackTeamAccounts, slackOpenUrl } from "@/lib/slack-connection";
import type { SlackStatus } from "@waka/protocol/api";

type Params = { params: Promise<{ orgId: string }> };

async function connectionStatus(orgId: string, canManage: boolean) {
  const connection = await db.query.slackConnection.findFirst({
    where: { organizationId: orgId },
    columns: {
      allowTeamAccountsInChannels: true, allowExternalChannels: true, defaultAllowExternalPrompt: true, replyWithoutMention: true,
      slackTeamId: true, slackTeamName: true, appId: true, updatedAt: true,
    },
    with: { createdBy: { columns: { name: true } } },
  }) ?? null;
  const configured = slackConfigured();
  const status = {
    configured,
    externalPermissionsEnabled: await isSlackExternalPermissionsEnabled({ team: { id: orgId } }),
    allowTeamAccountsInChannels: connection?.allowTeamAccountsInChannels ?? true,
    allowExternalChannels: connection?.allowExternalChannels ?? true,
    defaultAllowExternalPrompt: connection?.defaultAllowExternalPrompt ?? false,
    replyWithoutMention: connection?.replyWithoutMention ?? false,
    connected: Boolean(connection),
    workspaceName: connection?.slackTeamName ?? null,
    connectedAt: connection?.updatedAt.toISOString() ?? null,
    createdBy: canManage ? connection?.createdBy?.name ?? null : null,
    canManage,
    installUrl: configured && canManage ? `/api/orgs/${encodeURIComponent(orgId)}/channels/slack/install` : null,
    openUrl: slackOpenUrl(connection),
  };
  return json(status satisfies SlackStatus);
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
  await disconnectSlack(ctx.actor);
  return connectionStatus(ctx.actor.organizationId, true);
}
