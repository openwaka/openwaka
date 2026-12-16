import { captureConversion } from "@/lib/analytics/server";
import { json, requireOrgAdmin, requireOrgMember, type OrgActor } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { discordConfigured } from "@/lib/discord-config";
import { discordBindingForMember, discordConnectionForOrg, removeDiscordConnection } from "@/lib/discord-connection";
import type { DiscordConnection } from "@/lib/discord-connection-view";
import { isDiscordChannelEnabled } from "@/lib/feature-flags";

type Params = { params: Promise<{ orgId: string }> };

async function connectionStatus(actor: OrgActor, enabled: boolean) {
  const { organizationId, memberId } = actor;
  const [connection, binding] = await Promise.all([
    discordConnectionForOrg(organizationId), memberId ? discordBindingForMember(memberId) : null,
  ]);
  const configured = discordConfigured();
  const canManage = isOrgAdminRole(actor.role);
  const path = `/api/orgs/${encodeURIComponent(organizationId)}/channels/discord`;
  return json({
    configured, enabled, canManage,
    connected: Boolean(connection),
    guildId: connection?.guildId ?? null,
    guildName: connection?.guildName ?? null,
    connectedAt: connection?.updatedAt.toISOString() ?? null,
    openUrl: connection ? `https://discord.com/channels/${connection.guildId}` : null,
    installUrl: enabled && configured && canManage ? `${path}/install` : null,
    linkUrl: enabled && configured ? `${path}/link` : null,
    memberLinked: Boolean(binding),
    memberDiscordUsername: binding?.discordUsername ?? null,
  } satisfies DiscordConnection);
}

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return connectionStatus(ctx.actor, await isDiscordChannelEnabled({ team: { id: orgId } }));
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await isDiscordChannelEnabled({ team: { id: orgId } })) return json({ error: "not_found" }, 404);
  const connection = await discordConnectionForOrg(orgId);
  if (connection && await removeDiscordConnection(orgId, connection.guildId)) {
    captureConversion("waka_channel_disconnected", ctx.actor.userId, undefined, { org_id: orgId, channel: "discord" });
  }
  return connectionStatus(ctx.actor, true);
}
