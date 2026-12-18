import type { Locale } from "../../lib/locale";

/** What Waka tells a sender it does not serve: a Slack guest, or someone it cannot identify on the team's workspace. */
export const SLACK_REFUSAL: Record<"guest" | "unknown" | "legacy", Record<Locale, string>> = {
  guest: {
    en: "Slack guests need a verified Waka team account with the same email to use Waka.",
    zh: "Slack 访客需要拥有同邮箱的已验证 Waka 团队账号才能使用 Waka。",
    "pt-BR": "Convidados do Slack precisam de uma conta de equipe verificada na Waka com o mesmo e-mail para usar a Waka.",
    de: "Slack-Gäste benötigen ein verifiziertes Waka-Teamkonto mit derselben E-Mail-Adresse, um Waka zu nutzen.",
  },
  legacy: {
    en: "Waka can't reply to this Slack account.",
    zh: "Waka 无法回复这个 Slack 账号。",
    "pt-BR": "A Waka não pode responder a esta conta do Slack.",
    de: "Waka kann diesem Slack-Konto nicht antworten.",
  },
  unknown: {
    en: "Hi! Waka is currently set to respond to team members only in this channel. A team admin can manage external access at https://openwaka.com/channels — or try Waka for your own team at https://openwaka.com.",
    zh: "你好！Waka 当前在此频道仅响应本团队成员。团队管理员可在 https://openwaka.com/channels 管理外部成员访问，也欢迎前往 https://openwaka.com 为你的团队体验 Waka。",
    "pt-BR": "Olá! A Waka está configurada para responder apenas a membros da equipe neste canal. Um admin da equipe pode gerenciar o acesso externo em https://openwaka.com/channels — ou experimente a Waka para sua equipe em https://openwaka.com.",
    de: "Hallo! Waka antwortet in diesem Kanal derzeit nur Teammitgliedern. Ein Team-Admin kann den externen Zugriff unter https://openwaka.com/channels verwalten – oder probieren Sie Waka für Ihr eigenes Team unter https://openwaka.com aus.",
  },
};

export const SLACK_EXTERNAL_NOTICE = {
  paused: {
    en: "Waka is paused in external Slack Connect channels for this workspace.",
    zh: "此工作区已暂停在外部 Slack Connect 频道中使用 Waka。",
    "pt-BR": "A Waka está pausada nos canais externos do Slack Connect deste espaço de trabalho.",
    de: "Waka ist in externen Slack-Connect-Kanälen dieses Workspaces pausiert.",
  },
};

const refusals = new Set(Object.values(SLACK_REFUSAL).flatMap(copy => Object.values(copy)));

// Slack wraps bare URLs in mrkdwn links in message echoes and conversations.replies.
export function isSlackRefusal(text: unknown): boolean {
  return typeof text === "string" && refusals.has(text.replace(/<(https:\/\/openwaka\.com(?:\/channels)?)\/?(?:\|[^>]*)?>/g, "$1"));
}
