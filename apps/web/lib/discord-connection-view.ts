import { z } from "zod";

import { discordSnowflake } from "./discord-channels-view-model";

const connection = z.object({
  configured: z.boolean(), enabled: z.boolean(), connected: z.boolean(), canManage: z.boolean(), memberLinked: z.boolean(),
  guildId: discordSnowflake.nullish(),
  guildName: z.string().min(1).nullish(),
  connectedAt: z.string().nullish(),
  openUrl: z.unknown(), installUrl: z.unknown(), linkUrl: z.unknown(),
  memberDiscordUsername: z.string().min(1).nullish(),
});

export function parseDiscordConnection(body: unknown) {
  const value = connection.safeParse(body).data;
  if (!value) return null;
  const { configured, enabled, connected, canManage, memberLinked, installUrl, linkUrl } = value;
  const guildId = connected ? value.guildId ?? null : null;
  const openUrl = guildId ? `https://discord.com/channels/${guildId}` : null;
  return {
    configured, enabled, connected, canManage, memberLinked, guildId,
    guildName: connected ? value.guildName ?? null : null,
    connectedAt: connected ? value.connectedAt ?? null : null,
    openUrl: value.openUrl === openUrl ? openUrl : null,
    installUrl: enabled && configured && canManage && typeof installUrl === "string" &&
      /^\/api\/orgs\/[\w%-]+\/channels\/discord\/install$/.test(installUrl) ? installUrl : null,
    linkUrl: enabled && configured && typeof linkUrl === "string" &&
      /^\/api\/orgs\/[\w%-]+\/channels\/discord\/link$/.test(linkUrl) ? linkUrl : null,
    memberDiscordUsername: memberLinked ? value.memberDiscordUsername ?? null : null,
  };
}

export type DiscordConnection = NonNullable<ReturnType<typeof parseDiscordConnection>>;

const RESULTS = {
  connected: "discordResultConnected",
  linked: "discordResultLinked",
  denied: "discordResultDenied",
  invalid_state: "discordResultInvalidState",
  forbidden: "discordResultForbidden",
  guild_taken: "discordResultGuildTaken",
  user_taken: "discordResultUserTaken",
  exchange_failed: "discordResultExchangeFailed",
  not_configured: "discordResultNotConfigured",
} as const;

export type DiscordOAuthResult = keyof typeof RESULTS;
export type DiscordResultNotice = { key: typeof RESULTS[DiscordOAuthResult]; ok: boolean };

export function discordResultNotice(result: string | null | undefined): DiscordResultNotice | null {
  if (!result || !Object.hasOwn(RESULTS, result)) return null;
  return { key: RESULTS[result as DiscordOAuthResult], ok: result === "connected" || result === "linked" };
}
