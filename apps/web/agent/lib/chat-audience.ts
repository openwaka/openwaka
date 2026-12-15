import { db } from "@waka/db";

import { resolveSlackChannelPolicy } from "../../lib/slack-channel-policy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { slackThreadTarget } from "./slack-auth";
import { readSlackRoom, verifiedSlackAudience, type SlackAudience } from "./slack-channel-meta";
import { resolveSlackMember, scheduledSlackMember } from "./slack-member";
import { isExternalSlackSender, memberScope, requireMember, verifiedExternalSlackRoom, type MemberAuth } from "./tool-support";

export type SlackReviewRecipient = { userId: string; memberId: string; slackUserId: string };
type ChatAudience = {
  audience: SlackAudience;
  room?: [string, string];
  teamAllowed: boolean;
  policy?: Awaited<ReturnType<typeof resolveSlackChannelPolicy>>;
  recipient?: SlackReviewRecipient;
};
const unknown: ChatAudience = { audience: "unknown", teamAllowed: false };

async function slackRoom(auth: MemberAuth, signal: AbortSignal): Promise<ChatAudience> {
  const identity = memberScope(auth);
  const attrs = auth.current?.attributes;
  if (!identity || !attrs || typeof attrs.slackTeamId !== "string") return unknown;
  if (isExternalSlackSender(auth)) {
    const verified = await verifiedExternalSlackRoom(auth);
    return verified ? { ...verified, audience: "external", teamAllowed: true } : unknown;
  }
  const team = attrs.slackTeamId;
  const scheduled = !!attrs.scheduledOccurrenceId;
  const thread = scheduled ? attrs.threadId : attrs.slackThreadId;
  if (typeof thread !== "string") return unknown;
  const { channelId } = slackThreadTarget(thread);
  const connection = await slackConnectionForTeam(team, true);
  if (connection?.organizationId !== identity.orgId) return unknown;
  const { botToken, botUserId } = connection;
  const room = await readSlackRoom(botToken, channelId);
  if (channelId.startsWith("D") && room.audience !== "direct") return unknown;
  const verified = [botUserId];
  let reviewRecipient: SlackReviewRecipient | undefined;
  if (scheduled) {
    await requireMember(auth);
    const recipient = identity.memberId ?? attrs.scheduledRecipientMemberId;
    if (recipient === undefined && attrs.scheduledVisibility === "org" && room.audience === "external") {
      const policy = await resolveSlackChannelPolicy(identity.orgId, team, channelId);
      return { audience: "external", room: [team, channelId], policy,
        teamAllowed: policy.enabled && policy.workspaceAllowExternal && policy.allowExternalPrompt };
    }
    if (typeof recipient !== "string" || (room.audience === "direct" && !room.peer)) return unknown;
    const member = await db.query.member.findFirst({
      where: { id: recipient, organizationId: identity.orgId, ...(identity.userId && { userId: identity.userId }) },
      columns: { userId: true }, with: { user: { columns: { email: true } } },
    });
    if (!member) return unknown;
    const peer = room.audience === "direct" ? room.peer : undefined;
    const linked = await scheduledSlackMember(botToken, team, identity.orgId, member.user.email, peer);
    if (linked?.id !== recipient) return unknown;
    reviewRecipient = { userId: member.userId, memberId: recipient, slackUserId: linked.slackUserId };
  } else {
    const sender = attrs.slackUserId;
    if (typeof sender !== "string" || (room.audience === "direct" && room.peer !== sender)) return unknown;
    const linked = await resolveSlackMember(sender, team, false, true);
    if (!linked || linked.memberId !== identity.memberId || linked.userId !== identity.userId || linked.orgId !== identity.orgId) return unknown;
    verified.push(sender);
  }
  const audience = await verifiedSlackAudience(room.audience, botToken, team, channelId, verified, signal);
  const policy = audience === "external" ? await resolveSlackChannelPolicy(identity.orgId, team, channelId) : undefined;
  const teamAllowed = teamAudience(audience) || !!(policy?.enabled && policy.workspaceAllowExternal);
  return { audience, room: [team, channelId], teamAllowed, policy, recipient: reviewRecipient };
}

// Share directory reads for one principal and turn. Execution and delivery omit the cache key.
const reads = new WeakMap<object, WeakMap<object, Promise<ChatAudience>>>();
export async function chatAudience(auth: MemberAuth, readScope?: AbortSignal | { id: string } | null): Promise<ChatAudience> {
  const principal = auth.current;
  if (!principal) return unknown;
  if (principal.authenticator !== "waka-slack") {
    return ["waka-web", "waka-telegram", "waka-whatsapp"].includes(principal.authenticator) ? { audience: "direct", teamAllowed: true } : unknown;
  }
  const signal = readScope instanceof AbortSignal ? readScope : undefined;
  signal?.throwIfAborted();
  const read = () => slackRoom(auth, signal ?? new AbortController().signal).catch(() => {
    signal?.throwIfAborted();
    return unknown;
  });
  if (!readScope) return read();
  let cache = reads.get(readScope);
  if (!cache) reads.set(readScope, cache = new WeakMap());
  let result = cache.get(principal);
  if (!result) cache.set(principal, result = read());
  return result;
}

export function teamAudience(audience: SlackAudience) {
  return audience === "direct" || audience === "public" || audience === "private" || audience === "group";
}

export async function requireTeamAudience(auth: MemberAuth) {
  const { audience, teamAllowed } = await chatAudience(auth);
  if (!teamAllowed) throw new Error("Team resources are unavailable in this chat.");
  return audience;
}

export function slackNeedsReview(room: ChatAudience, scheduled = false) {
  return !room.teamAllowed || (room.audience === "external" &&
    (scheduled ? room.policy?.newPostsMode : room.policy?.threadReplyMode) !== "auto");
}

export async function requireScheduledSlackAudience(auth: MemberAuth, room?: ChatAudience) {
  const current = room ?? await chatAudience(auth);
  const { audience, policy, teamAllowed, recipient } = current;
  if (policy?.enabled && !policy.workspaceAllowExternal) throw new Error("slack_external_paused");
  if (!teamAllowed || (auth.current?.attributes.scheduledVisibility !== "org" && audience !== "direct")) {
    throw new Error("slack_task_audience_unavailable");
  }
  if (slackNeedsReview(current, true)) {
    if (!recipient) throw new Error("slack_preview_requires_member");
    return recipient;
  }
}
