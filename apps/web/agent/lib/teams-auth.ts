import { db, teamsThreadTarget, type TeamsThread } from "@waka/db";
import { teamsContinuationToken } from "eve/channels/teams";

import { teamsConnectionForTenant, type TeamsConnection } from "../../lib/teams-connection";
import { resolveTeamsMember } from "./teams-member";
import type { MemberAuth } from "./tool-support";
import { memberAuth } from "./whatsapp-auth";

export { teamsThreadTarget };

export function teamsSessionKey(ref: TeamsThread, memberId: string) {
  return JSON.stringify([teamsContinuationToken(ref), ref.connectionId, memberId, ref.userId]);
}

export function teamsAuth(connection: TeamsConnection, ref: TeamsThread,
  identity: { memberId: string | null; userId: string | null }, extra: Record<string, string> = {}) {
  return memberAuth("waka-teams", { ...identity, orgId: connection.organizationId }, {
    organizationId: connection.organizationId, teamsTenantId: ref.tenantId, teamsUserId: ref.userId,
    teamsAadObjectId: ref.aadObjectId ?? "", teamsConversationId: ref.conversationId,
    teamsReplyToId: ref.replyToActivityId ?? "", teamsServiceUrl: connection.serviceUrl,
    teamsConversationType: ref.conversationType, teamsTeamId: ref.teamId ?? "", teamsChannelId: ref.channelId ?? "",
    teamsThreadId: JSON.stringify(ref), teamsExternalSender: "false", ...extra,
  });
}

export async function teamsInstallation(orgId: string, ref: TeamsThread) {
  const connection = await teamsConnectionForTenant(ref.tenantId, true);
  if (!connection || connection.organizationId !== orgId || connection.id !== ref.connectionId) throw new Error("teams_not_configured");
  return connection;
}

/** Verify the original Teams sender and the Waka membership again, including for service-owned runs. */
export async function verifyTeamsActor(auth: MemberAuth, fresh = true) {
  const principal = auth.current;
  const attrs = principal?.attributes;
  if (!principal || principal.authenticator !== "waka-teams" || !attrs || typeof attrs.orgId !== "string" ||
      typeof attrs.teamsThreadId !== "string") throw new Error("teams_member_unavailable");
  const ref = teamsThreadTarget(attrs.teamsThreadId);
  const connection = await teamsInstallation(attrs.orgId, ref);
  if (attrs.organizationId !== attrs.orgId || ref.tenantId !== attrs.teamsTenantId || ref.userId !== attrs.teamsUserId || ref.conversationId !== attrs.teamsConversationId ||
      connection.serviceUrl !== attrs.teamsServiceUrl || ref.conversationType !== attrs.teamsConversationType ||
      (ref.replyToActivityId ?? "") !== attrs.teamsReplyToId) throw new Error("teams_thread_unavailable");
  const member = await resolveTeamsMember(connection, ref, false, fresh);
  if (!member || (attrs.memberId && attrs.memberId !== member.memberId) || (attrs.userId && attrs.userId !== member.userId)) {
    throw new Error("teams_member_unavailable");
  }
  if (attrs.scheduledOccurrenceId) {
    const validPrincipal = attrs.scheduledVisibility === "org"
      ? principal.principalType === "service" && principal.principalId === attrs.orgId && !attrs.userId && !attrs.memberId
      : attrs.scheduledVisibility === "personal" && principal.principalType === "user" && principal.principalId === member.userId &&
        attrs.userId === member.userId && attrs.memberId === member.memberId;
    if (!validPrincipal || attrs.threadId !== attrs.teamsThreadId || attrs.scheduledRecipientMemberId !== member.memberId ||
        typeof attrs.scheduledSegmentId !== "string" || typeof attrs.scheduledOccurrenceId !== "string") {
      throw new Error("teams_member_unavailable");
    }
    const segment = await db.query.message.findFirst({
      where: { id: attrs.scheduledSegmentId, organizationId: member.orgId, role: "assistant",
        turn: { createdByUserId: member.userId },
        chat: { platform: "teams", channelId: attrs.teamsThreadId, threadRootId: member.memberId } },
      columns: { turnId: true, chatId: true },
    });
    if (!segment || !await db.query.reminderOccurrence.findFirst({
      where: { id: attrs.scheduledOccurrenceId, messageId: segment.turnId, status: "executed",
        reminder: { chatId: segment.chatId, organizationId: member.orgId, createdByUserId: member.userId,
          visibility: attrs.scheduledVisibility === "org" ? "org" : "personal" } }, columns: { id: true },
    })) throw new Error("teams_member_unavailable");
  } else if (principal.principalType !== "user" || principal.principalId !== member.userId ||
      attrs.memberId !== member.memberId || attrs.userId !== member.userId) throw new Error("teams_member_unavailable");
  return { ref, connection, member };
}
