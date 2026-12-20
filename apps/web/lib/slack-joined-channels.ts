import { callSlackApi } from "eve/channels/slack";

import { slackAudience, verificationApi } from "../agent/lib/slack-channel-meta";

/** Channels the Waka bot has joined, external ones first. At most 10 pages. */
export async function joinedSlackChannels(botToken: string, signal?: AbortSignal) {
  const channels = new Map<string, { id: string; name: string; isPrivate: boolean; isExternal: boolean }>();
  const seen = new Set<string>();
  let cursor = "";
  do {
    seen.add(cursor);
    const page = await callSlackApi({
      botToken, api: verificationApi(signal), operation: "conversations.list",
      body: { types: "public_channel,private_channel", exclude_archived: true, limit: 200, cursor },
    });
    if (!page.ok || !Array.isArray(page.channels)) throw new Error("Slack channel list unavailable");
    for (const channel of page.channels) {
      const id = channel?.id;
      if (channel?.is_member !== true || channel.is_archived || typeof id !== "string" || !/^[CG][A-Z0-9]+$/.test(id)) continue;
      channels.set(id, {
        id, name: channel.name || id, isPrivate: channel.is_private === true, isExternal: slackAudience(channel, id) === "external",
      });
    }
    const next = (page.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
    cursor = typeof next === "string" ? next : "";
  } while (cursor && !seen.has(cursor) && seen.size < 10);
  return [...channels.values()].sort((a, b) => Number(b.isExternal) - Number(a.isExternal) || a.name.localeCompare(b.name));
}
