import { db } from "@waka/db";

import { SLACK_EMAIL_DOMAIN, slackPlaceholderPrefix } from "../../lib/auth/placeholder-email";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { scheduledRecipient } from "./scheduled-recipient";
import type { SessionIdentity } from "./identity";
import type { resolveSlackMember } from "./slack-member";
import { memberAuth } from "./whatsapp-auth";
import type { SlackWebhookConnection } from "./slack-webhook";

export type SlackSessionConnection = Pick<SlackWebhookConnection, "id">;

// Eve's continuation token starts with the Slack channel ID, including for group DMs.
export function sharedSlackThread(address: string, _connection?: SlackSessionConnection) {
  return !address.startsWith("D");
}

export function slackMemberAuth(connection: SlackWebhookConnection, member: NonNullable<Awaited<ReturnType<typeof resolveSlackMember>>>,
  slackUserId: string, slackThreadId: string, extra?: Record<string, string>) {
  const auth = memberAuth("waka-slack", member, {
    slackTeamId: connection.slackTeamId, slackUserId, slackThreadId, ...extra,
  });
  // Eve persists the principal (including issuer), but not its attributes, on delivery.admitted.
  // Bind a shared caller to the exact Slack account and membership even after relinking.
  if (sharedSlackThread(slackThreadId, connection)) auth.issuer = `slack:${connection.id}:${member.memberId}:${slackUserId}`;
  return auth;
}

export function slackSessionAddress(address: string, connection: SlackSessionConnection, attrs?: Record<string, unknown>) {
  if (attrs?.slackExternalSender === "true") {
    if (typeof attrs.slackUserId !== "string" || !attrs.slackUserId) throw new Error("Slack session requires a sender.");
    return JSON.stringify([address, "external", connection.id, attrs.slackUserId]);
  }
  if (typeof attrs?.memberId !== "string" || !attrs.memberId) throw new Error("Slack session requires a workspace member.");
  return sharedSlackThread(address, connection)
    ? JSON.stringify([address, "team", connection.id])
    : JSON.stringify([address, attrs.memberId]);
}

export function slackThreadTarget(threadId: string) {
  if (/^[CDG][A-Z0-9]+$/.test(threadId)) return { channelId: threadId };
  const [channelId, threadTs, extra] = threadId.split(":");
  if (extra !== undefined || !/^[CDG][A-Z0-9]+$/.test(channelId) || !/^\d+\.\d+$/.test(threadTs ?? "")) {
    throw new Error("slack_thread_unavailable");
  }
  return { channelId, threadTs };
}

// Eve starts a proactive post with no thread and remembers its root ts after the first send.
// The approved destination remains the channel for the whole isolated occurrence.
export function slackDeliveryTarget(attrs: Record<string, unknown> | undefined, channel: { channelId?: unknown; threadTs?: unknown }) {
  const id = attrs?.scheduledOccurrenceId ? attrs.threadId : attrs?.slackThreadId;
  if (typeof id !== "string") return;
  const target = slackThreadTarget(id);
  if (target.channelId !== channel.channelId || (target.threadTs ? target.threadTs !== channel.threadTs : !attrs?.scheduledOccurrenceId)) return;
  return { ...target, id };
}

export async function requireSlackDeliveryTarget(
  orgId: string, attrs: Record<string, unknown> | undefined, metadata?: Record<string, unknown>,
) {
  const target = slackDeliveryTarget(attrs, metadata ?? {});
  const teamId = attrs?.slackTeamId;
  if (!target || typeof teamId !== "string" ||
      (metadata?.teamId && metadata.teamId !== teamId) ||
      (metadata?.installationTeamId && metadata.installationTeamId !== teamId)) throw new Error("Slack thread is unavailable.");
  const { channelId, threadTs } = target;
  const connection = await slackConnectionForTeam(teamId, true);
  if (connection?.organizationId !== orgId) throw new Error("Slack workspace is no longer connected.");
  return { connection, teamId, channelId, threadTs };
}

export async function checkSlackScheduledMember(orgId: string, userId: string, memberId: string, workspaceId?: string | null) {
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { slackTeamId: true } }).then((row) => row ?? null);
  if (!connection || (workspaceId !== undefined && connection.slackTeamId !== workspaceId)) {
    throw new Error("slack_not_configured");
  }
  const member = await db.query.member
    .findFirst({
      where: {
        id: memberId,
        organizationId: orgId,
        userId,
        user: {
          OR: [
            { emailVerified: true },
            {
              email: {
                like: slackPlaceholderPrefix(connection.slackTeamId) + "%" + `@${SLACK_EMAIL_DOMAIN}`,
              },
            },
          ],
        },
      },
      columns: { id: true },
    })
    .then((row) => row ?? null);
  if (!member) throw new Error("slack_member_unavailable");
  return connection.slackTeamId;
}

export async function verifySlackScheduledRun(identity: SessionIdentity, segmentId: string, threadId: string, workspaceId: string | null | undefined, eventRunId?: unknown) {
  const segment = await scheduledRecipient(identity.orgId, segmentId);
  const userId = segment?.turn.createdByUserId;
  if (typeof eventRunId === "string" && !threadId.startsWith("D")) {
    if (!segment || !workspaceId || !userId || identity.userId || identity.memberId ||
        segment.chat.platform !== "slack" || segment.chat.channelId !== threadId) throw new Error("slack_channel_unavailable");
    const organizationId = identity.orgId;
    const run = await db.query.eventHandlerRun.findFirst({
      where: { organizationId, id: eventRunId, status: "running", turnMessageId: segment.turnId }, columns: { handlerId: true },
    });
    if (!run || !await db.query.eventHandler.findFirst({ where: { organizationId, id: run.handlerId, status: "active",
      createdByUserId: userId, deliveryChannel: "chat", targetChatId: segment.chatId }, columns: { id: true } })) throw new Error("slack_channel_unavailable");
    if (!await db.query.slackConnection.findFirst({ where: { id: segment.chat.threadRootId, organizationId, slackTeamId: workspaceId },
      columns: { id: true } })) throw new Error("slack_installation_changed");
    const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
    if (!member) throw new Error("slack_member_unavailable");
    await checkSlackScheduledMember(organizationId, userId, member.id, workspaceId);
    return member.id;
  }
  if (segment && userId === null && identity.userId === null && identity.memberId === null && workspaceId &&
      segment.chat.platform === "slack" && segment.chat.channelId === threadId && !slackThreadTarget(threadId).channelId.startsWith("D")) {
    const connection = await db.query.slackConnection.findFirst({
      where: { id: segment.chat.threadRootId, organizationId: identity.orgId, slackTeamId: workspaceId }, columns: { id: true },
    });
    const occurrence = connection && await db.query.reminderOccurrence.findFirst({
      where: { messageId: segment.turnId, status: "executed", reminder: {
        organizationId: identity.orgId, chatId: segment.chatId, visibility: "org", executionMode: "turn", createdByUserId: { isNull: true },
      } }, columns: { id: true },
    });
    if (occurrence) return null;
  }
  if (!segment || !userId || segment.chat.platform !== "slack" || segment.chat.channelId !== threadId ||
      (identity.userId !== null && identity.userId !== userId) ||
      (identity.memberId !== null && identity.memberId !== segment.chat.threadRootId)) {
    throw new Error("slack_member_unavailable");
  }
  await checkSlackScheduledMember(identity.orgId, userId, segment.chat.threadRootId, workspaceId ?? null);
  return segment.chat.threadRootId;
}
