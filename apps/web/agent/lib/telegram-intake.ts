import { consumeTelegramCode, resolveTelegramMove, telegramMemberOf } from "@waka/db";
import type { TelegramMessage } from "eve/channels/telegram";

import { captureConversion } from "../../lib/analytics/server";
import { consumeTelegramConnectCallback, deliverChatConnectCallback } from "../../lib/chat-connect-callback";
import { appBaseURL } from "../../lib/auth/origin";

type Intake = { reply: string } | {
  member: NonNullable<Awaited<ReturnType<typeof telegramMemberOf>>>;
  telegramUserId: string;
};

export async function telegramIntake(message: TelegramMessage, env = process.env): Promise<Intake | null> {
  const userId = message.from?.id;
  if (message.chat.type !== "private" || !userId || message.from?.isBot || message.chat.id !== userId) return null;
  const text = message.text.trim();
  if (!text && !message.caption.trim() && !message.attachments.length) return null;

  const start = /^\/start(?:@[a-z0-9_]+)?(?:\s+(.*))?$/i.exec(text);
  const origin = appBaseURL(env);
  const linkFirst = "To chat with Waka, link your Telegram account from Chat apps first." +
    (origin ? "\n" + new URL("/login?next=%2Fchannels", origin).href : "");
  const action = /^\/confirm_move$/i.test(text) ? "confirm" : /^\/cancel_move$/i.test(text) ? "cancel" : null;
  const code = start?.[1];
  if (code || action) {
    const outcome = action ? await resolveTelegramMove(userId, action)
      : code && /^[a-zA-Z0-9_-]{32}$/.test(code) ? await consumeTelegramCode(userId, code) : null;
    if (outcome?.status === "confirmation_required") {
      return { reply: `This Telegram is linked to ${outcome.currentTeam}. Move it to ${outcome.targetTeam} (${outcome.targetEmail})? Send /confirm_move within 5 minutes, or /cancel_move to cancel.` };
    }
    if (outcome?.status === "move_pending") return { reply: "A move is already pending. Send /cancel_move before starting another." };
    if (outcome?.status === "cancelled") return { reply: "Move cancelled." };
    if (outcome?.status === "email_verification_required") return { reply: "Verify your email in Waka before linking Telegram." };
    if (outcome?.status !== "linked") return { reply: "This link code is wrong or expired. Get a new one in Waka." };
    captureConversion("waka_channel_connected", outcome.userId, undefined, { org_id: outcome.organizationId, channel: "telegram", source: "agent" });
    const pending = await consumeTelegramConnectCallback(outcome.codeHash).catch(() => null);
    if (pending) {
      await deliverChatConnectCallback(pending.callbackUrl, { outcome: "connected", connection: pending.memberId }).catch(() => undefined);
    }
    return { reply: `Linked to Waka for ${outcome.organizationName.trim().replace(/\s+/g, " ")}. You can chat here now.` };
  }

  const member = await telegramMemberOf(userId);
  if (!member) return { reply: linkFirst };
  if (start) return { reply: "Your Waka account is linked. You can chat here now." };
  return { member, telegramUserId: userId };
}
