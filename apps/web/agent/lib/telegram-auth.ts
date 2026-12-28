import { telegramMemberOf } from "@waka/db";

import { scheduledRecipient } from "./scheduled-recipient";
import { memberAuth } from "./whatsapp-auth";

export function telegramAuth(
  member: NonNullable<Awaited<ReturnType<typeof telegramMemberOf>>>,
  telegramUserId: string,
  extra: Record<string, string> = {},
  teamTask = false,
) {
  return memberAuth(
    "waka-telegram",
    teamTask ? { orgId: member.orgId, userId: null, memberId: null } : member,
    { ...extra, telegramUserId, telegramBoundAt: member.boundAt.toISOString() },
  );
}

/** A channel event can outlive the binding that started it. */
export async function currentTelegramLink(
  auth: { attributes: Record<string, unknown> } | null | undefined,
  telegramUserId: string,
) {
  const attrs = auth?.attributes;
  if (attrs?.telegramUserId !== telegramUserId) return false;
  const member = await telegramMemberOf(telegramUserId);
  return member !== null && member.orgId === attrs.orgId && member.boundAt.toISOString() === attrs.telegramBoundAt &&
    (!attrs.memberId || member.memberId === attrs.memberId);
}

export async function verifyTelegramScheduledRun(
  auth: { attributes: Record<string, unknown> },
  telegramUserId: string,
  segmentId: string,
  status: "unknown" | "failed" = "unknown",
) {
  const attrs = auth.attributes;
  if (typeof attrs.orgId !== "string" || attrs.telegramUserId !== telegramUserId) return false;
  const segment = await scheduledRecipient(attrs.orgId, segmentId, status);
  const member = await telegramMemberOf(telegramUserId);
  return member !== null && member.orgId === attrs.orgId && segment?.chat.platform === "telegram" && segment.chat.channelId === attrs.threadId &&
    segment.chat.threadRootId === member.memberId && segment.turn.createdByUserId === member.userId &&
    member.boundAt.toISOString() === attrs.telegramBoundAt;
}
