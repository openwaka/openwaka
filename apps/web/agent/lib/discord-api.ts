import { z } from "zod";

import { classifyDiscordChannelScope, discordOrigin } from "../../lib/discord-api";
import { discordSnowflake } from "../../lib/discord-channels-view-model";
import { readDiscordSettings } from "../../lib/discord-config";

export function discordSettings() {
  const settings = readDiscordSettings();
  if (!settings) throw new Error("discord_not_configured");
  return settings;
}

// Eve's handle targets the current conversation and accepts JSON only. Previews, uploads and
// post-approval delivery need bot requests to a different channel or multipart bodies.
async function request(path: string, body?: object, method = body ? "POST" : "GET", signal?: AbortSignal) {
  const form = body instanceof FormData;
  const response = await fetch(`${discordOrigin()}/api/v10${path}`, {
    method, redirect: "error",
    headers: {
      Authorization: `Bot ${discordSettings().botToken}`,
      ...(body && !form && { "Content-Type": "application/json" }),
    },
    body: form ? body : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Discord request failed (${response.status})`);
  return response.json();
}

const channelSchema = z.object({
  id: discordSnowflake, guild_id: discordSnowflake, name: z.string(), type: z.number(),
  parent_id: discordSnowflake.nullish(), permission_overwrites: z.unknown().optional(),
});
type Channel = z.infer<typeof channelSchema>;
const cache = new Map<string, { channel: Channel; expires: number }>();

async function readChannel(guildId: string, id: string, fresh: boolean): Promise<Channel> {
  const cached = cache.get(id);
  if (!fresh && cached && cached.expires > Date.now() && cached.channel.guild_id === guildId) return cached.channel;
  const channel = channelSchema.parse(await request(`/channels/${discordSnowflake.parse(id)}`));
  if (channel.id !== id || channel.guild_id !== guildId) throw new Error("Discord channel mismatch");
  if (cache.size >= 512) cache.delete(cache.keys().next().value!);
  cache.set(id, { channel, expires: Date.now() + 60_000 });
  return channel;
}

export async function discordDestination(guildId: string, targetId: string, fresh = false) {
  const target = await readChannel(guildId, targetId, fresh);
  const parent = [10, 11, 12].includes(target.type)
    ? await readChannel(guildId, discordSnowflake.parse(target.parent_id), fresh) : target;
  if (parent.type !== 0 && parent.type !== 5) throw new Error("Unsupported Discord channel");
  return { channelId: parent.id, name: parent.name, detectedScope: classifyDiscordChannelScope(parent, guildId) };
}

export async function discordHasRole(guildId: string, userId: string, allowed: string[]) {
  const member = await request(`/guilds/${discordSnowflake.parse(guildId)}/members/${discordSnowflake.parse(userId)}`);
  return member?.user?.id === userId && Array.isArray(member.roles) && allowed.some(id => member.roles.includes(id));
}

export async function discordDm(userId: string) {
  const dm = await request("/users/@me/channels", { recipient_id: discordSnowflake.parse(userId) });
  if (dm.type !== 1 || !dm.recipients?.some((recipient: { id: string }) => recipient.id === userId)) {
    throw new Error("Discord DM recipient mismatch");
  }
  return discordSnowflake.parse(dm.id);
}

export async function discordMessage(channelId: string, body: object, messageId?: string) {
  const path = `/channels/${discordSnowflake.parse(channelId)}/messages`;
  const message = await request(messageId ? `${path}/${discordSnowflake.parse(messageId)}` : path,
    { ...body, allowed_mentions: { parse: [] } }, messageId ? "PATCH" : "POST");
  if (message.channel_id !== channelId) throw new Error("Discord message destination mismatch");
  return discordSnowflake.parse(message.id);
}

export async function uploadDiscordFile(channelId: string, file: { data: Uint8Array; filename: string }, signal?: AbortSignal) {
  const form = new FormData();
  form.set("payload_json", JSON.stringify({ allowed_mentions: { parse: [] } }));
  form.set("files[0]", new Blob([new Uint8Array(file.data)]), file.filename);
  const message = await request(`/channels/${discordSnowflake.parse(channelId)}/messages`, form, "POST", signal);
  if (!message.id || message.channel_id !== channelId) throw new Error("Discord upload failed");
}
