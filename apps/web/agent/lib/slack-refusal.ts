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
  invite: {
    en: "Hi! I can't answer you here yet. <@USER>, could you ask a team admin to turn on outside access for this channel?",
    zh: "你好！我暂时还不能在这里回答。<@USER>，能请团队管理员为这个频道开启外部提问吗？",
    "pt-BR": "Olá! Ainda não posso responder aqui. <@USER>, pode pedir a um administrador da equipe para liberar perguntas de fora neste canal?",
    de: "Hallo! Ich kann hier noch nicht antworten. <@USER>, könnten Sie einen Teamadmin bitten, Fragen von außen in diesem Kanal zu erlauben?",
  },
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

const refusals = new Set([...Object.values(SLACK_REFUSAL), ...Object.values(SLACK_EXTERNAL_NOTICE)].flatMap(copy => Object.values(copy)));
// Threads still hold the wording sent before the notice explained what to ask the admin for.
const EARLIER = /^(?:Hi! Waka is currently set to respond to team members only|你好！Waka 当前在此频道仅响应本团队成员|Olá! A Waka está configurada para responder apenas a membros|Hallo! Waka antwortet in diesem Kanal derzeit nur Teammitgliedern)/;

export function isSlackRefusal(text: unknown): boolean {
  return typeof text === "string" && (EARLIER.test(text) ||
    refusals.has(text.replace(/<@[UW][A-Z0-9]+(?:\|[^>]*)?>(?: <@[UW][A-Z0-9]+(?:\|[^>]*)?>)*/, "<@USER>")));
}
