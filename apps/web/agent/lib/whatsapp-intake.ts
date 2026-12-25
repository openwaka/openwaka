import type { WelcomeRecipient } from "./channel-welcome";
import {
  confirmWhatsappTeamNumber,
  consumeWhatsappBindCode,
  resolveWhatsappMove,
  hashWhatsappBindCode,
  whatsappBindCodeIn,
  whatsappCurrentNumber,
  whatsappLinkedMemberOf,
  whatsappOrgAiChatExempt,
  whatsappSenderAiChatAvailable,
  whatsappSenderCountry,
  type WhatsappMember,
} from "@waka/db";

import { captureConversion } from "../../lib/analytics/server";
import { appBaseURL } from "../../lib/auth/origin";
import { consumeWhatsappConnectCallback, deliverChatConnectCallback } from "../../lib/chat-connect-callback";
import type { Locale } from "../../lib/locale";
import { withOrg } from "../../lib/org-link";
import { linkedReply, withdrawFirstQuestionOffer, type FirstQuestionOffer } from "./first-question";

/**
 * What the WhatsApp channel does with an inbound message, decided before any model call:
 * - a short message carrying a link code links the sender's WhatsApp account and gets an offer to answer what they asked
 *   before, or the fixed welcome, in the language Waka speaks with that member;
 * - a sender outside the WhatsApp AI markets gets the availability notice unless their linked team is exempt;
 * - a sender with no linked member gets the sign-in link (nothing when BETTER_AUTH_URL is unset);
 * - a linked member's message starts or continues an Eve turn as that member.
 */
export type WhatsappIntake =
  | { kind: "reply"; reason: "linked" | "link_invalid" | "confirmation_required" | "move_pending" | "cancelled" | "rate_limited" | "email_verification_required" | "region_unavailable" | "not_linked"; text: string; welcome?: WelcomeRecipient; offer?: FirstQuestionOffer }
  | { kind: "turn"; member: WhatsappMember }
  | { kind: "ignore" };

const CONFIRM_MOVE = ["CONFIRM MOVE", "确认迁移", "CONFIRMAR"];
const CANCEL_MOVE = ["CANCEL MOVE", "取消迁移", "CANCELAR"];
const commandIn = (text: string) => text.trim().toUpperCase();

/** Whether the message answers a move question, also when no move is waiting. */
export const isWhatsappMoveReply = (text: string) => [...CONFIRM_MOVE, ...CANCEL_MOVE].includes(commandIn(text));

/** A sender has no account language until linked: go by the country of the number. */
export function whatsappSenderLocale(waUserId: string): Locale {
  const market = whatsappSenderCountry(waUserId);
  return market === "CN" ? "zh" : market === "BR" ? "pt-BR" : "en";
}

export async function whatsappIntake(input: { waUserId: string; text: string; displayNumber?: string; env?: NodeJS.ProcessEnv }): Promise<WhatsappIntake> {
  const env = input.env ?? process.env;
  const { waUserId } = input;
  const market = whatsappSenderCountry(waUserId);
  const allowed = (organizationId?: string) => whatsappSenderAiChatAvailable(waUserId, { organizationId, env });
  const linkedSenderAllowed = async () => allowed() || whatsappOrgAiChatExempt((await whatsappLinkedMemberOf(waUserId))?.organizationId, env);
  const origin = webOrigin(env);
  const teamNumber = input.displayNumber || whatsappCurrentNumber(env);
  const portuguese = market === "BR";

  const code = whatsappBindCodeIn(input.text);
  const command = commandIn(input.text);
  const confirm = CONFIRM_MOVE.includes(command);
  const cancel = CANCEL_MOVE.includes(command);
  const outcome = code ? await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(code), waUserId, teamNumber })
    : confirm || cancel ? await resolveWhatsappMove(waUserId, teamNumber, confirm ? "confirm" : "cancel") : null;
  // Without a pending move, let the conversation handle the Portuguese reply.
  const chatReply = outcome?.status === "no_pending_move" && (command === "CONFIRMAR" || command === "CANCELAR");
  if (outcome && !chatReply) {
    const localized = (en: string, zh: string, pt: string) => market === "CN" ? zh : portuguese ? pt : en;
    switch (outcome.status) {
      case "confirmation_required": {
        const { currentTeam, targetTeam, targetEmail } = outcome;
        await withdrawFirstQuestionOffer("whatsapp", waUserId);
        return { kind: "reply", reason: outcome.status, text: localized(
          `This WhatsApp is linked to ${currentTeam}. Move it to ${targetTeam} (${targetEmail})? Reply CONFIRM MOVE within 5 minutes, or CANCEL MOVE to cancel.`,
          `此 WhatsApp 当前关联到「${currentTeam}」。要迁移到「${targetTeam}」（${targetEmail}）吗？请在 5 分钟内回复“确认迁移”，或回复“取消迁移”。`,
          `Este WhatsApp está vinculado à equipe ${currentTeam}. Mover para ${targetTeam} (${targetEmail})? Responda CONFIRMAR em até 5 minutos ou CANCELAR para cancelar.`,
        ) };
      }
      case "move_pending":
        return { kind: "reply", reason: outcome.status, text: localized("A move is already pending. Reply CANCEL MOVE before starting another.", "已有待确认的迁移。请先回复“取消迁移”。", "Já há uma mudança pendente. Responda CANCELAR antes de iniciar outra.") };
      case "cancelled":
        return { kind: "reply", reason: outcome.status, text: localized("Move cancelled.", "迁移已取消。", "Mudança cancelada.") };
      case "rate_limited":
        return { kind: "reply", reason: outcome.status, text: localized("Too many link attempts. Try again in 15 minutes.", "关联尝试次数过多，请在 15 分钟后重试。", "Muitas tentativas. Tente novamente em 15 minutos.") };
      case "email_verification_required":
        return { kind: "reply", reason: outcome.status, text: localized("Verify your Waka email before linking WhatsApp.", "请先验证 Waka 邮箱，再关联 WhatsApp。", "Verifique seu e-mail no Waka antes de vincular o WhatsApp.") };
    }
    if (outcome.status === "linked") {
      captureConversion("waka_channel_connected", outcome.userId, undefined, { org_id: outcome.organizationId, channel: "whatsapp", source: "agent", ...(outcome.relinked && { change_kind: "relink" }) });
      const pending = await consumeWhatsappConnectCallback(outcome.memberId).catch(() => null);
      if (pending) {
        await deliverChatConnectCallback(pending.callbackUrl, { outcome: "connected", connection: pending.memberId }).catch(() => undefined);
      }
    }
    const reason = outcome.status === "linked" ? "linked" : "link_invalid";
    const canChat = outcome.status === "linked" ? allowed(outcome.organizationId) : await linkedSenderAllowed();
    if (!canChat) {
      const chinese = market === "CN";
      const confirmation = outcome.status === "linked"
        ? (chinese ? "已关联 Waka。" : "Your Waka account is linked.")
        : (chinese ? "关联码无效或已过期。" : "Your link code is invalid or has expired.");
      return { kind: "reply", reason, text: confirmation + "\n" + whatsappAvailabilityNotice(market, origin, outcome.status === "linked" ? outcome.organizationId : undefined) };
    }
    if (outcome.status === "linked") {
      return { kind: "reply", reason, ...await linkedReply("whatsapp", waUserId, outcome, whatsappSenderLocale(waUserId), env) };
    }
    let text = portuguese ? "Este código expirou ou é inválido. Gere outro no Waka." : "This link code is wrong or expired. Get a new one in Waka.";
    if (origin) text += "\n" + new URL("/login?next=%2Fchannels%3Fconnect%3Dwhatsapp", origin).href;
    return { kind: "reply", reason, text };
  }

  const member = await whatsappLinkedMemberOf(waUserId);
  if (!allowed(member?.organizationId)) return { kind: "reply", reason: "region_unavailable", text: whatsappAvailabilityNotice(market, origin, member?.organizationId) };
  if (!member) {
    if (!origin) return { kind: "ignore" };
    const link = new URL("/login", origin);
    link.searchParams.set("next", "/channels?connect=whatsapp");
    const greeting = market === "BR"
      ? "Para conversar com o Waka, entre ou crie sua conta e vincule seu WhatsApp:"
      : "To chat with Waka, sign in or create an account and link your WhatsApp:";
    return { kind: "reply", reason: "not_linked", text: `${greeting}\n${link.href}` };
  }
  // A linked member who writes to the current number is connected through it: no new code needed.
  if (teamNumber && member.teamNumber !== teamNumber) await confirmWhatsappTeamNumber(member.memberId, teamNumber);
  return { kind: "turn", member: { memberId: member.memberId, organizationId: member.organizationId, userId: member.userId } };
}

function whatsappAvailabilityNotice(market: string | null, origin: string | null, organizationId?: string): string {
  const channelsUrl = new URL(organizationId ? withOrg("/channels", organizationId) : "/channels", origin ?? "https://openwaka.com");
  const message = market === "CN"
    ? "这个号码暂不支持 WhatsApp AI 对话。前往 Open Waka 官网选择其他聊天应用。"
    : "WhatsApp AI chat is unavailable for this number. Visit Open Waka to choose another chat app.";
  return message + "\n" + channelsUrl.href;
}

/** The web app's public origin, or null when it is unset or not a plain http(s) URL. */
function webOrigin(env: NodeJS.ProcessEnv): string | null {
  const raw = appBaseURL(env);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}
