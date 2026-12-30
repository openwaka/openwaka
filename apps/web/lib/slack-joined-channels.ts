import { callSlackApi } from "eve/channels/slack";

import { slackAudience, verificationApi } from "../agent/lib/slack-channel-meta";

type ListedChannel = Record<string, unknown> & { id?: unknown; name?: string };

/** Every active channel the bot can see, or those of them that `user` is in. At most 10 pages. Slack hides private channels the bot has not joined. */
async function* listedChannels(botToken: string, limit: number, signal?: AbortSignal, user?: string): AsyncGenerator<ListedChannel> {
  const seen = new Set<string>();
  let cursor = "";
  do {
    seen.add(cursor);
    const page = await callSlackApi({
      botToken, api: verificationApi(signal), operation: user ? "users.conversations" : "conversations.list",
      body: { types: "public_channel,private_channel", exclude_archived: true, limit, cursor, ...(user && { user }) },
    });
    if (!page.ok || !Array.isArray(page.channels)) throw new Error("Slack channel list unavailable");
    yield* page.channels;
    const next = (page.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
    cursor = typeof next === "string" ? next : "";
  } while (cursor && !seen.has(cursor) && seen.size < 10);
}

/** Finds a channel by exact name, including public channels the bot has not joined. */
export async function slackChannelIdByName(botToken: string, name: string, signal?: AbortSignal) {
  for await (const channel of listedChannels(botToken, 1_000, signal)) {
    if (typeof channel?.id === "string" && channel.name?.toLowerCase() === name.toLowerCase()) return channel.id;
  }
}

/** Channels the Waka bot has joined, external ones first. At most 10 pages. */
export async function joinedSlackChannels(botToken: string, signal?: AbortSignal, requireVisibility = false) {
  const channels = new Map<string, { id: string; name: string; isPrivate: boolean; isExternal: boolean }>();
  for await (const channel of listedChannels(botToken, 200, signal)) {
    const id = channel?.id;
    if (channel?.is_member !== true || channel.is_archived || channel.is_im || channel.is_mpim || typeof id !== "string" || !/^[CG][A-Z0-9]+$/.test(id)) continue;
    const audience = slackAudience(channel, id);
    // A missing privacy or sharing flag must never make a channel public in member-facing discovery.
    if (requireVisibility && (typeof channel.is_private !== "boolean" || audience === "unknown" || !channel.name)) continue;
    channels.set(id, {
      id, name: channel.name || id, isPrivate: channel.is_private === true, isExternal: audience === "external",
    });
  }
  return [...channels.values()].sort((a, b) => Number(b.isExternal) - Number(a.isExternal) || a.name.localeCompare(b.name));
}

/** The channels this person is in, public ones included. Combine with `joinedSlackChannels` for those Waka is in too. */
export async function memberSlackChannelIds(botToken: string, user: string, signal?: AbortSignal) {
  const ids = new Set<string>();
  for await (const channel of listedChannels(botToken, 999, signal, user)) if (typeof channel?.id === "string") ids.add(channel.id);
  return ids;
}

/** The joined channels Waka may read without being asked: public, without guests or people from other companies. */
export async function openSlackChannels(botToken: string, signal?: AbortSignal) {
  return (await joinedSlackChannels(botToken, signal, true)).filter(channel => !channel.isPrivate && !channel.isExternal);
}
