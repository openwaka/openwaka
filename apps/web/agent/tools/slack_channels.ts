import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { joinedSlackChannels } from "../../lib/slack-joined-channels";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { chatAudience, slackReadAccess, turnChatAudience } from "../lib/chat-audience";
import { slackChannelHasMember, SLACK_VERIFICATION_MS } from "../lib/slack-channel-meta";

const listChannels = defineTool({
  availableInSubagents: false,
  description: "List joined Slack channels accessible to the requester. Search by part of a name. " +
    "Results may be incomplete. Outside a 1:1 DM, other private and shared channels are left out. Refer to channels as #name or <#C...> mentions, never bare IDs.",
  inputSchema: z.object({
    query: z.string().trim().max(100).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }).strict(),
  async execute({ query, limit = 50 }, ctx) {
    const { auth } = ctx.session;
    const room = await chatAudience(auth);
    const member = (await slackReadAccess(auth, room))?.member;
    if (!member) throw new Error("Channel discovery requires a verified internal Slack chat.");
    const connection = await slackConnectionForTeam(member.teamId, true);
    if (connection?.organizationId !== member.orgId) throw new Error("This Slack workspace is no longer connected.");
    const { botToken } = connection;
    const { slackUserId } = member;
    const deadline = AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
    const joined = await joinedSlackChannels(botToken, deadline, true);
    const needle = query?.toLowerCase();
    // Others in a shared room may not belong to the requester's private channels, so even the names stay out of it.
    const nameable = room.audience === "direct" ? joined
      : joined.filter(ch => (!ch.isPrivate && !ch.isExternal) || ch.id === room.room?.[1]);
    const matches = nameable.filter(ch => !needle || ch.name.toLowerCase().includes(needle));
    const restricted = matches.filter(ch => ch.isPrivate || ch.isExternal).slice(0, 20);
    const allowed = new Set<string>();
    for (let i = 0; i < restricted.length && !deadline.aborted; i += 3) {
      await Promise.all(restricted.slice(i, i + 3).map(async ch => {
        if (await slackChannelHasMember(botToken, ch.id, slackUserId, deadline)) allowed.add(ch.id);
      }));
    }
    ctx.abortSignal.throwIfAborted();
    // Even the count and truncation flag must not reveal inaccessible channels.
    const visible = matches.filter(ch => (!ch.isPrivate && !ch.isExternal) || allowed.has(ch.id));
    const channels = visible.slice(0, limit).map(({ id, name, isPrivate, isExternal }) =>
      ({ name, mention: `<#${id}>`, isPrivate, isExternal }));
    return { channels, totalReturned: channels.length, truncated: visible.length > limit };
  },
});

export default defineDynamic(async ctx => {
  const auth = ctx.session.auth;
  if (auth.current?.authenticator !== "waka-slack") return null;
  return (await slackReadAccess(auth, await turnChatAudience(ctx)))?.member ? { list_slack_channels: listChannels } : null;
});
