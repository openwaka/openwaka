import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { joinedSlackChannels, memberSlackChannelIds } from "../../lib/slack-joined-channels";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { chatAudience, hasWebSlackTools, isWebSlackCaller, slackReadAccess, turnChatAudience, webSlackAudience } from "../lib/chat-audience";
import { slackChannelHasMember, SLACK_VERIFICATION_MS } from "../lib/slack-channel-meta";
import { slackActor } from "../lib/slack-post";
import { requireMember } from "../lib/tool-support";

const listChannels = defineTool({
  availableInSubagents: false,
  description: "List joined Slack channels accessible to the requester. From web chat or a web goal, only channels that both the requester and Waka are in. Search by part of a name. " +
    "Results may be incomplete. Outside a 1:1 DM, other private and shared channels are left out. Refer to channels as #name or <#C...> mentions, never bare IDs.",
  inputSchema: z.object({
    query: z.string().trim().max(100).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }).strict(),
  async execute({ query, limit = 50 }, ctx) {
    const { auth } = ctx.session;
    const room = await chatAudience(auth);
    const deadline = AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
    let botToken: string;
    let slackUserId: string;
    let isDirect = room.audience === "direct";
    const web = isWebSlackCaller(auth.current);
    if (web) {
      const verified = await requireMember(auth);
      if (!verified.userId || !verified.memberId || !room.teamAllowed) {
        throw new Error("Channel discovery requires a verified internal chat with Slack connected.");
      }
      isDirect = (await webSlackAudience(auth, { orgId: verified.orgId, userId: verified.userId, memberId: verified.memberId })) === "direct";
      try {
        const resolved = await slackActor({ organizationId: verified.orgId, userId: verified.userId }, deadline);
        botToken = resolved.connection.botToken;
        slackUserId = resolved.slackUserId;
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        if (code === "slack_not_configured") throw new Error("This Slack workspace is no longer connected.");
        throw new Error("Could not verify your Slack account in the connected workspace. Make sure your verified email matches your Slack account.");
      }
    } else {
      const member = (await slackReadAccess(auth, room))?.member;
      if (!member) throw new Error("Channel discovery requires a verified internal Slack chat.");
      const connection = await slackConnectionForTeam(member.teamId, true);
      if (connection?.organizationId !== member.orgId) throw new Error("This Slack workspace is no longer connected.");
      botToken = connection.botToken;
      slackUserId = member.slackUserId;
    }
    const [joined, own] = await Promise.all([
      joinedSlackChannels(botToken, deadline, true), web ? memberSlackChannelIds(botToken, slackUserId, deadline) : undefined,
    ]);
    const needle = query?.toLowerCase();
    // Others in a shared room may not belong to the requester's private channels, so even the names stay out of it.
    const nameable = isDirect ? joined
      : joined.filter(ch => (!ch.isPrivate && !ch.isExternal) || ch.id === room.room?.[1]);
    const matches = nameable.filter(ch => (!own || own.has(ch.id)) && (!needle || ch.name.toLowerCase().includes(needle)));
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
  const room = await turnChatAudience(ctx);
  if (auth.current?.authenticator === "waka-slack") {
    return (await slackReadAccess(auth, room))?.member ? { list_slack_channels: listChannels } : null;
  }
  return await hasWebSlackTools(auth, room) ? { list_slack_channels: listChannels } : null;
});
