import { db } from "@waka/db";

import { SLACK_EMAIL_DOMAIN, slackPlaceholderPrefix } from "../../lib/auth/placeholder-email";

import type { SessionIdentity } from "./identity";

export function slackThreadTarget(threadId: string) {
  const [channelId, threadTs, extra] = threadId.split(":");
  if (extra !== undefined || !/^[CDG][A-Z0-9]+$/.test(channelId) || !/^\d+\.\d+$/.test(threadTs ?? "")) {
    throw new Error("slack_thread_unavailable");
  }
  return { channelId, threadTs };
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

export async function verifySlackScheduledRun(identity: SessionIdentity, segmentId: string, threadId: string, workspaceId: string | null | undefined) {
  const segment = await db.query.message
    .findFirst({
      where: { id: segmentId, organizationId: identity.orgId, role: "assistant" },
      columns: {},
      with: {
        turn: { columns: { createdByUserId: true } },
        chat: { columns: { platform: true, channelId: true, threadRootId: true } },
      },
    })
    .then((row) => row ?? null);
  const userId = segment?.turn.createdByUserId;
  if (!segment || !userId || segment.chat.platform !== "slack" || segment.chat.channelId !== threadId ||
      (identity.userId !== null && identity.userId !== userId) ||
      (identity.memberId !== null && identity.memberId !== segment.chat.threadRootId)) {
    throw new Error("slack_member_unavailable");
  }
  await checkSlackScheduledMember(identity.orgId, userId, segment.chat.threadRootId, workspaceId ?? null);
  return segment.chat.threadRootId;
}
