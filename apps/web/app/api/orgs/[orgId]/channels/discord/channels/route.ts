import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { classifyDiscordChannelScope, listDiscordGuildChannels, listDiscordGuildRoles } from "@/lib/discord-api";
import {
  defaultDiscordChannelPolicy, discordChannelPatchSchema, normalizeDiscordChannelPolicy, type DiscordChannelPolicyValue,
} from "@/lib/discord-channel-policy";
import type { DiscordChannelsResponse } from "@/lib/discord-channels-view-model";
import { readDiscordSettings } from "@/lib/discord-config";
import { discordConnectionForOrg, invalidateDiscordConnections } from "@/lib/discord-connection";
import { isDiscordChannelEnabled } from "@/lib/feature-flags";

type Params = { params: Promise<{ orgId: string }> };

async function admin(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await isDiscordChannelEnabled({ team: { id: orgId } })) return json({ error: "not_found" }, 404);
  return ctx.actor;
}

export async function GET(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const { organizationId } = actor;
  const connection = await discordConnectionForOrg(organizationId);
  if (!connection) return json({ error: "discord_not_connected" }, 404);
  const config = readDiscordSettings();
  if (!config) return json({ error: "discord_not_configured" }, 503);
  const { guildId, guildName, allowExternalChannels } = connection;
  const result = await Promise.all([
    listDiscordGuildChannels(guildId, config.botToken), listDiscordGuildRoles(guildId, config.botToken),
  ]).catch(() => null);
  if (!result) return json({ error: "discord_channels_unavailable" }, 502);
  const [channels, roles] = result;
  const rows = await db.query.discordChannelPolicy.findMany({ where: { organizationId, guildId } });
  const policies = new Map(rows.map(row => [row.discordChannelId, normalizeDiscordChannelPolicy(row)]));
  return json({
    guildId, guildName, allowExternalChannels, roles,
    channels: channels.map(channel => {
      const detectedScope = classifyDiscordChannelScope(channel, guildId);
      const policy = policies.get(channel.id) ?? defaultDiscordChannelPolicy(detectedScope);
      return { id: channel.id, name: channel.name, detectedScope, policy };
    }).sort((a, b) => a.policy.channelScope.localeCompare(b.policy.channelScope) || a.name.localeCompare(b.name)),
  } satisfies DiscordChannelsResponse);
}

export async function PATCH(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const parsed = discordChannelPatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const { organizationId, userId } = actor;
  const { allowExternalChannels, updates = [] } = parsed.data;
  const result = await db.transaction(async tx => {
    // A disconnect must wait for all policy writes or leave no installation for this patch.
    const connection = tables.discordConnection;
    const [row] = await tx.select({ guildId: connection.guildId, allow: connection.allowExternalChannels })
      .from(connection).where(eq(connection.organizationId, organizationId)).for("update");
    if (!row) return null;
    if (allowExternalChannels !== undefined && allowExternalChannels !== row.allow) {
      await tx.update(connection).set({ allowExternalChannels, updatedAt: connection.updatedAt })
        .where(eq(connection.organizationId, organizationId));
    }
    const table = tables.discordChannelPolicy;
    const policies: Record<string, DiscordChannelPolicyValue> = {};
    for (const update of updates) {
      const policy = normalizeDiscordChannelPolicy(update);
      const set = { ...policy, updatedByUserId: userId, guildId: row.guildId };
      await tx.insert(table).values({ ...set, organizationId, discordChannelId: update.channelId })
        .onConflictDoUpdate({ target: [table.organizationId, table.discordChannelId], set });
      policies[update.channelId] = policy;
    }
    return { allowExternalChannels: allowExternalChannels ?? row.allow, policies };
  });
  if (!result) return json({ error: "discord_not_connected" }, 404);
  invalidateDiscordConnections();
  return json(result);
}
