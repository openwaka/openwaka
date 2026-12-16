import { db } from "@waka/db";

import { resolveDiscordChannelPolicy } from "../../lib/discord-channel-policy";
import { discordBindingForMember, discordConnectionForGuild } from "../../lib/discord-connection";
import { isDiscordChannelEnabled } from "../../lib/feature-flags";
import { discordDestination, discordDm, discordHasRole } from "./discord-api";
import type { SessionIdentity } from "./identity";
import type { MemberAuth } from "./tool-support";

export type DiscordReviewRecipient = { userId: string; memberId: string; discordUserId: string };

export async function linkedDiscordMember(orgId: string, memberId: string) {
  const member = await db.query.member.findFirst({
    where: { id: memberId, organizationId: orgId }, columns: { userId: true },
  });
  return member && { orgId, userId: member.userId, memberId };
}

export async function currentDiscordLink(orgId: string, memberId: string, discordUserId: string, boundAt?: unknown) {
  const binding = await discordBindingForMember(memberId);
  if (binding?.organizationId !== orgId || binding.discordUserId !== discordUserId ||
      (boundAt !== undefined && binding.boundAt.toISOString() !== boundAt)) return;
  const member = await linkedDiscordMember(orgId, memberId);
  return member && { ...member, discordUserId };
}

export async function discordGuildRoom(orgId: string, attrs: Record<string, unknown>, external = false) {
  const { discordGuildId: guild, discordChannelId: channel, discordThreadId: target, discordUserId: sender } = attrs;
  if (typeof guild !== "string" || typeof channel !== "string" || typeof target !== "string" || attrs.discordIsDm) return;
  const connection = await discordConnectionForGuild(guild, true);
  if (connection?.organizationId !== orgId || (attrs.discordConnectionId && attrs.discordConnectionId !== connection.id)) return;
  const destination = await discordDestination(guild, target);
  if (destination.channelId !== channel) return;
  const policy = await resolveDiscordChannelPolicy(orgId, guild, channel, destination.detectedScope);
  if (!policy.enabled || (policy.channelScope === "external" && !policy.workspaceAllowExternal)) return;
  if (external && (policy.channelScope !== "external" || !policy.allowExternalPrompt ||
      typeof sender !== "string" || !sender ||
      (policy.allowedRoleIds?.length && !await discordHasRole(guild, sender, policy.allowedRoleIds)))) return;
  return { room: [guild, channel] as [string, string], policy };
}

// Verify the claimed occurrence against the stored destination. A team-owned task stays
// installation-bound and cannot inherit a member's identity after an unlink.
async function scheduledRecipient(scope: SessionIdentity, attrs: Record<string, unknown>) {
  const { scheduledSegmentId: id, scheduledOccurrenceId: occurrenceId, threadId } = attrs;
  if (typeof id !== "string" || typeof occurrenceId !== "string" || typeof threadId !== "string" ||
      threadId !== attrs.discordChannelId || threadId !== attrs.discordThreadId) return;
  const segment = await db.query.message.findFirst({
    where: { id, organizationId: scope.orgId, role: "assistant", status: "unknown" },
    columns: { turnId: true, chatId: true },
    with: { chat: { columns: { platform: true, channelId: true, threadRootId: true, chatType: true } },
      turn: { columns: { createdByUserId: true } } },
  });
  if (!segment || segment.chat.platform !== "discord" || segment.chat.channelId !== threadId ||
      (segment.chat.chatType === "p2p") !== (attrs.discordIsDm === "true")) return;
  const occurrence = await db.query.reminderOccurrence.findFirst({
    where: { id: occurrenceId, messageId: segment.turnId, status: "executed", reminder: {
      organizationId: scope.orgId, chatId: segment.chatId, executionMode: "turn",
      visibility: scope.userId ? "personal" : "org",
      createdByUserId: segment.turn.createdByUserId ?? { isNull: true },
    } }, columns: { id: true },
  });
  if (!occurrence) return;
  if (!segment.turn.createdByUserId) {
    if (!scope.userId && !attrs.scheduledRecipientMemberId && !attrs.discordIsDm &&
        segment.chat.threadRootId === attrs.discordConnectionId) return null;
    return;
  }
  if (segment.chat.threadRootId !== attrs.scheduledRecipientMemberId ||
      (scope.userId && (scope.memberId !== segment.chat.threadRootId || scope.userId !== segment.turn.createdByUserId))) return;
  return { memberId: segment.chat.threadRootId, userId: segment.turn.createdByUserId };
}

export async function verifiedDiscordMemberRoom(scope: SessionIdentity, auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  if (!attrs) return;
  const scheduled = !!attrs.scheduledOccurrenceId;
  const recipient = scheduled ? await scheduledRecipient(scope, attrs) : scope;
  if (recipient === undefined) return;
  let linked: DiscordReviewRecipient | undefined;
  if (recipient) {
    if (!recipient.memberId || typeof attrs.discordUserId !== "string") return;
    linked = await currentDiscordLink(scope.orgId, recipient.memberId, attrs.discordUserId, attrs.discordBoundAt);
    if (!linked || linked.userId !== recipient.userId) return;
  }
  if (attrs.discordIsDm === "true") {
    if (!linked || attrs.discordGuildId || typeof attrs.discordChannelId !== "string" ||
        attrs.discordThreadId !== attrs.discordChannelId || !await isDiscordChannelEnabled({ team: { id: scope.orgId } })) return;
    if (scheduled && await discordDm(linked.discordUserId) !== attrs.discordChannelId) return;
    return { audience: "direct" as const, teamAllowed: true, discordRecipient: linked };
  }
  if (scheduled && attrs.scheduledVisibility !== "org") return;
  const verified = await discordGuildRoom(scope.orgId, attrs);
  if (!verified) return;
  const { policy } = verified;
  if (!linked && (policy.channelScope !== "external" || !policy.allowExternalPrompt ||
      policy.allowedRoleIds?.length || policy.newPostsMode !== "auto")) return;
  return { ...verified, audience: policy.channelScope, teamAllowed: true, discordRecipient: linked };
}
