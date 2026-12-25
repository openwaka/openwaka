import type { WelcomeRecipient } from "./channel-welcome";
import { consumeTelegramCode, resolveTelegramMove, telegramMemberOf } from "@waka/db";
import type { TelegramMessage } from "eve/channels/telegram";

import { captureConversion } from "../../lib/analytics/server";
import { consumeTelegramConnectCallback, deliverChatConnectCallback } from "../../lib/chat-connect-callback";
import { telegramBotUsername } from "../../lib/telegram-bot";
import { appBaseURL } from "../../lib/auth/origin";
import { acceptLanguageLocale, type Locale } from "../../lib/locale";
import { memberLocale } from "./chat-link-copy";
import { keepFirstQuestion, linkedReply, withdrawFirstQuestionOffer, type FirstQuestionOffer } from "./first-question";
import { claimNotice } from "./notice-limit";

type Intake = { reply: string; welcome?: WelcomeRecipient; offer?: FirstQuestionOffer } | {
  member: NonNullable<Awaited<ReturnType<typeof telegramMemberOf>>>;
  telegramUserId: string;
};

const copy = {
  en: {
    group: "I only work in private chats. Message me here:",
    linkFirst: "To chat with Waka, link your Telegram account from Chat apps first.",
    move: (from: string, to: string, email: string) => `This Telegram is linked to ${from}. Move it to ${to} (${email})? Send /confirm_move within 5 minutes, or /cancel_move to cancel.`,
    movePending: "A move is already pending. Send /cancel_move before starting another.",
    cancelled: "Move cancelled.",
    noMove: "There is no pending move for this Telegram account.",
    otherBot: "That command is addressed to a different bot.",
    verifyEmail: "Verify your email in Waka before linking Telegram.",
    invalid: "This link code is wrong or expired. Get a new one in Waka.",
    alreadyLinked: "Your Waka account is linked. You can chat here now.",
  },
  zh: {
    group: "我只在私聊里工作，请在这里和我对话：",
    linkFirst: "要和 Waka 对话，请先在「聊天应用」里关联你的 Telegram。",
    move: (from: string, to: string, email: string) => `这个 Telegram 已关联到「${from}」。要改为关联到「${to}」（${email}）吗？5 分钟内发送 /confirm_move 确认，发送 /cancel_move 取消。`,
    movePending: "已有一个待确认的迁移。请先发送 /cancel_move 取消。",
    cancelled: "迁移已取消。",
    noMove: "这个 Telegram 账号没有待确认的迁移。",
    otherBot: "这条指令是发给其他机器人的。",
    verifyEmail: "请先验证 Waka 邮箱，再关联 Telegram。",
    invalid: "这个关联链接无效或已过期。请在 Waka 里重新获取。",
    alreadyLinked: "你的 Waka 账号已关联，现在可以在这里对话了。",
  },
  "pt-BR": {
    group: "Eu só funciono em conversas privadas. Fale comigo aqui:",
    linkFirst: "Para conversar com a Waka, vincule primeiro sua conta do Telegram em Apps de mensagens.",
    move: (from: string, to: string, email: string) => `Este Telegram está vinculado à equipe ${from}. Mudar para ${to} (${email})? Envie /confirm_move em até 5 minutos ou /cancel_move para cancelar.`,
    movePending: "Já há uma mudança pendente. Envie /cancel_move antes de iniciar outra.",
    cancelled: "Mudança cancelada.",
    noMove: "Não há mudança pendente para esta conta do Telegram.",
    otherBot: "Este comando é para outro bot.",
    verifyEmail: "Verifique seu e-mail na Waka antes de vincular o Telegram.",
    invalid: "Este código expirou ou é inválido. Gere outro na Waka.",
    alreadyLinked: "Sua conta Waka está vinculada. Pode conversar por aqui!",
  },
  de: {
    group: "Ich arbeite nur in privaten Chats. Schreiben Sie mir hier:",
    linkFirst: "Um mit Waka zu chatten, verknüpfen Sie zuerst Ihr Telegram-Konto unter Chat-Apps.",
    move: (from: string, to: string, email: string) => `Dieses Telegram ist mit ${from} verknüpft. In das Team ${to} (${email}) verschieben? Senden Sie innerhalb von 5 Minuten /confirm_move oder /cancel_move zum Abbrechen.`,
    movePending: "Es wartet bereits eine Verschiebung. Senden Sie /cancel_move, bevor Sie eine neue starten.",
    cancelled: "Verschiebung abgebrochen.",
    noMove: "Für dieses Telegram-Konto steht keine Verschiebung aus.",
    otherBot: "Dieser Befehl richtet sich an einen anderen Bot.",
    verifyEmail: "Bestätigen Sie Ihre E-Mail-Adresse in Waka, bevor Sie Telegram verknüpfen.",
    invalid: "Dieser Verknüpfungscode ist falsch oder abgelaufen. Fordern Sie in Waka einen neuen an.",
    alreadyLinked: "Ihr Waka-Konto ist verknüpft. Sie können jetzt hier chatten.",
  },
} satisfies Record<Locale, unknown>;

const START = /^\/start(?:@[a-z0-9_]+)?(?:\s+(.*))?$/i;
const MOVE = /^\/(confirm|cancel)_move(?:@([a-z0-9_]+))?$/i;

/** Commands that link or move an account. They are never a question, and leave one that waits alone. */
export const isTelegramLinkCommand = (text: string) => START.test(text.trim()) || MOVE.test(text.trim());

/** Waka has no group mode. Someone who mentions it in a group learns where it works, once a day per group. */
async function groupNotice({ chat, from, text, caption }: TelegramMessage): Promise<Intake | null> {
  const words = text || caption;
  if (!from || from.isBot || !words.includes("@")) return null;
  const username = await telegramBotUsername().catch(() => null);
  if (!username || !new RegExp(`@${username}(?![a-z0-9_])`, "i").test(words) || !await claimNotice("openwaka:telegram-group", 24 * 60, chat.id)) return null;
  return { reply: `${copy[acceptLanguageLocale(from.languageCode) ?? "en"].group}\nhttps://t.me/${username}` };
}

/**
 * What the Telegram channel does with a message, decided before any model call. Only private chats start a turn.
 * Replies before a link use the language of the sender's Telegram app. After a link the sender gets an offer to answer what
 * they asked before, or the welcome. Both, and replies to a linked member, use the language Waka speaks with that member
 * ([`memberLocale`](./chat-link-copy.ts)).
 */
export async function telegramIntake(message: TelegramMessage, env = process.env): Promise<Intake | null> {
  if (message.chat.type === "group" || message.chat.type === "supergroup") return groupNotice(message);
  const userId = message.from?.id;
  if (message.chat.type !== "private" || !userId || message.from?.isBot || message.chat.id !== userId) return null;
  const text = message.text.trim();
  if (!text && !message.caption.trim() && !message.attachments.length) return null;

  const senderLocale = acceptLanguageLocale(message.from?.languageCode) ?? "en";
  const say = copy[senderLocale];
  const start = START.exec(text);
  const origin = appBaseURL(env);
  const linkUrl = origin ? "\n" + new URL("/login?next=%2Fchannels%3Fconnect%3Dtelegram", origin).href : "";
  const move = MOVE.exec(text);
  if (move?.[2] && move[2].toLowerCase() !== (await telegramBotUsername()).toLowerCase()) {
    return { reply: say.otherBot };
  }
  const action = move ? (move[1].toLowerCase() === "confirm" ? "confirm" : "cancel") : null;
  const code = start?.[1];
  if (code || action) {
    const outcome = action ? await resolveTelegramMove(userId, action)
      : code && /^[a-zA-Z0-9_-]{32}$/.test(code) ? await consumeTelegramCode(userId, code) : null;
    if (outcome?.status === "confirmation_required") {
      await withdrawFirstQuestionOffer("telegram", userId);
      return { reply: say.move(outcome.currentTeam, outcome.targetTeam, outcome.targetEmail) };
    }
    if (outcome?.status === "move_pending") return { reply: say.movePending };
    if (outcome?.status === "no_pending_move") return { reply: say.noMove };
    if (outcome?.status === "cancelled") return { reply: say.cancelled };
    if (outcome?.status === "email_verification_required") return { reply: say.verifyEmail };
    if (outcome?.status !== "linked") return { reply: say.invalid + linkUrl };
    captureConversion("waka_channel_connected", outcome.userId, undefined, { org_id: outcome.organizationId, channel: "telegram", source: "agent", ...(outcome.relinked && { change_kind: "relink" }) });
    const pending = await consumeTelegramConnectCallback(outcome.codeHash).catch(() => null);
    if (pending) {
      await deliverChatConnectCallback(pending.callbackUrl, { outcome: "connected", connection: pending.memberId }).catch(() => undefined);
    }
    const { text: reply, ...linked } = await linkedReply("telegram", userId, outcome, senderLocale, env);
    return { reply, ...linked };
  }

  const member = await telegramMemberOf(userId);
  if (!member) {
    if (!isTelegramLinkCommand(text)) await keepFirstQuestion("telegram", userId, text, !text);
    return { reply: say.linkFirst + linkUrl };
  }
  if (start) {
    const locale = await memberLocale({ userId: member.userId, organizationId: member.orgId }) ?? senderLocale;
    return { reply: copy[locale].alreadyLinked };
  }
  return { member, telegramUserId: userId };
}
