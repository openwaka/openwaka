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
    en: "I can't answer here yet. Please ask the team that added Waka to turn on outside access for this channel.",
    zh: "我暂时还不能在这里回答。请联系添加 Waka 的团队，为这个频道开启外部提问。",
    "pt-BR": "Ainda não posso responder aqui. Peça à equipe que adicionou a Waka para liberar perguntas de fora neste canal.",
    de: "Ich kann hier noch nicht antworten. Bitten Sie das Team, das Waka hinzugefügt hat, Fragen von außen in diesem Kanal zu erlauben.",
  },
};

export const SLACK_EXTERNAL_NOTICE = {
  here: {
    en: "Hi! I can't answer people outside the team in this channel yet. <@USER>, would you like to turn that on?",
    zh: "你好！我暂时还不能在这个频道回答团队外的成员。<@USER>，要开启吗？",
    "pt-BR": "Olá! Ainda não posso responder a pessoas de fora da equipe neste canal. <@USER>, quer ativar isso?",
    de: "Hallo! Ich kann Personen außerhalb des Teams in diesem Kanal noch nicht antworten. <@USER>, möchten Sie das aktivieren?",
  },
  asked: {
    en: "I’ve asked <@USER> to turn on outside access for this channel.",
    zh: "我已请 <@USER> 为这个频道开启外部提问。",
    "pt-BR": "Pedi a <@USER> que libere perguntas de fora neste canal.",
    de: "Ich habe <@USER> gebeten, Fragen von außen in diesem Kanal zu erlauben.",
  },
  followUp: {
    en: "I can't answer people outside the team in this channel yet. Please follow up with <@USER>.",
    zh: "我暂时还不能在这个频道回答团队外的成员，请找 <@USER> 跟进。",
    "pt-BR": "Ainda não posso responder a pessoas de fora da equipe neste canal. Fale com <@USER>.",
    de: "Ich kann Personen außerhalb des Teams in diesem Kanal noch nicht antworten. Bitte wenden Sie sich an <@USER>.",
  },
  declined: {
    en: "I won't answer people outside the team in this channel for now. Please follow up with <@USER>.",
    zh: "我暂时不会在这个频道回答团队外的成员，请找 <@USER> 跟进。",
    "pt-BR": "Por enquanto, não vou responder a pessoas de fora da equipe neste canal. Fale com <@USER>.",
    de: "Ich antworte Personen außerhalb des Teams in diesem Kanal vorerst nicht. Bitte wenden Sie sich an <@USER>.",
  },
  enabled: {
    en: "People outside the team can now mention @Waka in this channel.",
    zh: "团队外的成员现在可以在这个频道 @Waka 了。",
    "pt-BR": "Quem é de fora da equipe já pode mencionar @Waka neste canal.",
    de: "Auch Personen außerhalb des Teams können jetzt @Waka in diesem Kanal erwähnen.",
  },
  askAgain: {
    en: "People outside the team can now mention @Waka in this channel. Please ask again.",
    zh: "团队外的成员现在可以在这个频道 @Waka 了。请再问一次。",
    "pt-BR": "Quem é de fora da equipe já pode mencionar @Waka neste canal. Faça sua pergunta de novo.",
    de: "Auch Personen außerhalb des Teams können jetzt @Waka in diesem Kanal erwähnen. Bitte fragen Sie noch einmal.",
  },
  paused: {
    en: "Waka is paused in external Slack Connect channels for this workspace.",
    zh: "此工作区已暂停在外部 Slack Connect 频道中使用 Waka。",
    "pt-BR": "A Waka está pausada nos canais externos do Slack Connect deste espaço de trabalho.",
    de: "Waka ist in externen Slack-Connect-Kanälen dieses Workspaces pausiert.",
  },
};

/** What each person can do while Waka is paused in external channels. Only the notice for members names the admins. */
export const SLACK_PAUSED: Record<Locale, { admin(settings?: string): string; member(admins: string): string; outside: string }> = {
  en: {
    admin: settings => `You can turn it back on in ${settings ? `<${settings}|Chat apps>` : "Chat apps"} → Slack.`,
    member: admins => `Ask ${admins ? `an admin (${admins})` : "a team admin"} to turn it back on.`,
    outside: "Waka can't answer in this channel right now. Please contact the team that invited you.",
  },
  zh: {
    admin: settings => `你可以在${settings ? ` <${settings}|聊天应用> ` : "聊天应用 "}→ Slack 里重新开启。`,
    member: admins => `请找${admins ? `管理员（${admins}）` : "团队管理员"}重新开启。`,
    outside: "Waka 暂时不能在这个频道里回答。请联系邀请你的团队。",
  },
  "pt-BR": {
    admin: settings => `Você pode reativá-la em ${settings ? `<${settings}|Apps de mensagem>` : "Apps de mensagem"} → Slack.`,
    member: admins => `Peça a um admin${admins ? ` (${admins})` : " da equipe"} para reativá-la.`,
    outside: "A Waka não pode responder neste canal agora. Fale com a equipe que convidou você.",
  },
  de: {
    admin: settings => `Sie können Waka unter ${settings ? `<${settings}|Chat-Apps>` : "Chat-Apps"} → Slack wieder einschalten.`,
    member: admins => `Bitten Sie ${admins ? `einen Admin (${admins})` : "einen Team-Admin"}, Waka wieder einzuschalten.`,
    outside: "Waka kann in diesem Kanal gerade nicht antworten. Bitte wenden Sie sich an das Team, das Sie eingeladen hat.",
  },
};

const refusals = new Set([...Object.values(SLACK_REFUSAL), ...Object.values(SLACK_EXTERNAL_NOTICE)].flatMap(copy => Object.values(copy)));
// Threads still hold the wording sent before the notice explained what to ask the admin for.
const EARLIER = /^(?:Hi! Waka is currently set to respond to team members only|你好！Waka 当前在此频道仅响应本团队成员|Olá! A Waka está configurada para responder apenas a membros|Hallo! Waka antwortet in diesem Kanal derzeit nur Teammitgliedern)/;

export function isSlackRefusal(text: unknown): boolean {
  return typeof text === "string" && (EARLIER.test(text) ||
    refusals.has(text.replace(/<@[UW][A-Z0-9]+(?:\|[^>]*)?>(?: <@[UW][A-Z0-9]+(?:\|[^>]*)?>)*/, "<@USER>")));
}
