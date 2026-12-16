import { db } from "@waka/db";

import {
  discordPolicySchema, normalizeChannelPolicy, type DiscordChannelPolicy, type DiscordChannelScope,
} from "./discord-channels-view-model";
import { isDiscordChannelEnabled } from "./feature-flags";

export { discordChannelPatchSchema } from "./discord-channels-view-model";
export type DiscordChannelPolicyValue = DiscordChannelPolicy;

export const DEFAULT_DISCORD_CHANNEL_POLICY: DiscordChannelPolicyValue = {
  channelScope: "external", allowExternalPrompt: false, allowedRoleIds: null, threadReplyMode: "preview", newPostsMode: "preview",
};

export function normalizeDiscordChannelPolicy(input: unknown): DiscordChannelPolicyValue {
  return normalizeChannelPolicy(discordPolicySchema.parse(input));
}

export function defaultDiscordChannelPolicy(channelScope: DiscordChannelScope = "external") {
  return normalizeChannelPolicy({ ...DEFAULT_DISCORD_CHANNEL_POLICY, channelScope });
}

export async function resolveDiscordChannelPolicy(
  orgId: string, guildId: string, channelId: string, detectedScope?: DiscordChannelScope,
) {
  const enabled = await isDiscordChannelEnabled({ team: { id: orgId } });
  const closed = { enabled, workspaceAllowExternal: false, ...DEFAULT_DISCORD_CHANNEL_POLICY };
  if (!enabled) return closed;
  const installation = { organizationId: orgId, guildId };
  try {
    const connection = await db.query.discordConnection.findFirst({
      where: installation, columns: { allowExternalChannels: true },
    });
    if (!connection) return closed;
    const row = await db.query.discordChannelPolicy.findFirst({ where: { ...installation, discordChannelId: channelId } });
    const policy = row ? normalizeDiscordChannelPolicy(row) : defaultDiscordChannelPolicy(detectedScope);
    return { enabled, workspaceAllowExternal: connection.allowExternalChannels, ...policy };
  } catch {
    console.warn("Discord channel policy unavailable, blocking external access");
    return closed;
  }
}
