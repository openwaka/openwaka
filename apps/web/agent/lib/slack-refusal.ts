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
    en: "Hi! In this channel I can only answer the team that added me, so I can't help you here yet. Please ask that team's Waka admin to open https://openwaka.com/channels, pick this channel, and set “Who can prompt” to “+ External”. Then mention me again. Want Waka for your own team? Start at https://openwaka.com.",
    zh: "你好！在这个频道里，我目前只能回答把我加进来的那个团队，所以暂时帮不了你。请让对方团队的 Waka 管理员打开 https://openwaka.com/channels ，选择这个频道，把「谁能提问」改成「+ 外部成员」，然后你再 @ 我就可以了。想让自己的团队也用上 Waka？从 https://openwaka.com 开始。",
    "pt-BR": "Olá! Neste canal, só posso responder à equipe que me adicionou, então ainda não consigo ajudar você aqui. Peça ao admin da Waka nessa equipe para abrir https://openwaka.com/channels, escolher este canal e mudar “Quem pode chamar” para “+ Externos”. Depois, me mencione de novo. Quer a Waka na sua equipe? Comece em https://openwaka.com.",
    de: "Hallo! In diesem Kanal kann ich nur dem Team antworten, das mich hinzugefügt hat, deshalb kann ich Ihnen hier noch nicht helfen. Bitten Sie den Waka-Admin dieses Teams, https://openwaka.com/channels zu öffnen, diesen Kanal auszuwählen und „Wer darf fragen“ auf „+ Extern“ zu stellen. Erwähnen Sie mich danach noch einmal. Waka für Ihr eigenes Team? Starten Sie unter https://openwaka.com.",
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
// Threads still hold the wording sent before the notice explained what to ask the admin for.
const EARLIER = /^(?:Hi! Waka is currently set to respond to team members only|你好！Waka 当前在此频道仅响应本团队成员|Olá! A Waka está configurada para responder apenas a membros|Hallo! Waka antwortet in diesem Kanal derzeit nur Teammitgliedern)/;

// Slack wraps bare URLs in mrkdwn links in message echoes and conversations.replies.
export function isSlackRefusal(text: unknown): boolean {
  return typeof text === "string" && (EARLIER.test(text) || refusals.has(text.replace(/<(https:\/\/openwaka\.com(?:\/channels)?)\/?(?:\|[^>]*)?>/g, "$1")));
}
