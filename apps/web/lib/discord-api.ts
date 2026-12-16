import { z } from "zod";

import { discordSnowflake, type DiscordRole } from "./discord-channels-view-model";

export function discordOrigin() {
  const fake = process.env.NODE_ENV !== "production" && process.env.WAKA_E2E_DISCORD_ORIGIN;
  if (!fake) return "https://discord.com";
  const url = new URL(fake);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || url.username || url.password) {
    throw new Error("WAKA_E2E_DISCORD_ORIGIN must be a local http origin");
  }
  return url.origin;
}

async function discordRequest(path: string, authorization: string, fetcher: typeof fetch, body?: URLSearchParams) {
  const response = await fetcher(`${discordOrigin()}/api/v10${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: authorization },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Discord request failed (${response.status})`);
  return response.json();
}

const namedResource = z.object({ id: discordSnowflake, name: z.string().min(1) });
const tokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.literal("Bearer"),
  guild: namedResource.optional(),
});

export async function exchangeDiscordOAuthCode(
  settings: { clientId: string; clientSecret: string }, code: string, redirectUri: string, fetcher = fetch,
) {
  const authorization = `Basic ${Buffer.from(`${settings.clientId}:${settings.clientSecret}`).toString("base64")}`;
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
  return tokenSchema.parse(await discordRequest("/oauth2/token", authorization, fetcher, body));
}

export async function fetchDiscordCurrentUser(accessToken: string, fetcher = fetch) {
  const user = await discordRequest("/users/@me", `Bearer ${accessToken}`, fetcher);
  return z.object({ id: discordSnowflake, username: z.string().min(1) }).parse(user);
}

export async function fetchDiscordGuild(guildId: string, botToken: string, fetcher = fetch) {
  const guild = namedResource.parse(await discordRequest(`/guilds/${discordSnowflake.parse(guildId)}`, `Bot ${botToken}`, fetcher));
  if (guild.id !== guildId) throw new Error("Discord guild mismatch");
  return guild;
}

const channelSchema = namedResource.extend({ type: z.number(), permission_overwrites: z.unknown().optional() });

export async function listDiscordGuildChannels(guildId: string, botToken: string, fetcher = fetch) {
  const result = await discordRequest(`/guilds/${discordSnowflake.parse(guildId)}/channels`, `Bot ${botToken}`, fetcher);
  return z.array(channelSchema).parse(result).filter(channel => channel.type === 0 || channel.type === 5);
}

export async function listDiscordGuildRoles(guildId: string, botToken: string, fetcher = fetch): Promise<DiscordRole[]> {
  const result = await discordRequest(`/guilds/${discordSnowflake.parse(guildId)}/roles`, `Bot ${botToken}`, fetcher);
  return z.array(namedResource).parse(result).filter(role => role.id !== guildId);
}

const permissionBits = z.string().regex(/^\d+$/);
const overwrites = z.array(z.object({
  id: z.string().min(1), type: z.union([z.literal(0), z.literal(1)]), deny: permissionBits, allow: permissionBits.optional(),
}));

export function classifyDiscordChannelScope(
  channel: { type: number; permission_overwrites?: unknown }, guildId: string,
): "internal" | "external" {
  if (channel.type !== 0 && channel.type !== 5) return "external";
  const parsed = overwrites.safeParse(channel.permission_overwrites);
  if (!parsed.success) return "external";
  const everyone = parsed.data.filter(entry => entry.id === guildId && entry.type === 0);
  return everyone.length === 1 && (BigInt(everyone[0].deny) & BigInt(1024)) !== BigInt(0) ? "internal" : "external";
}
