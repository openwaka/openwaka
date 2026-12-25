import type { Locale } from "../../lib/locale";

/** What Waka tells a sender it does not serve. A room can see some of these, so none names an admin or says who left a team. */
export const SLACK_REFUSAL: Record<"guest" | "outside" | "removed" | "noTeam" | "unknown" | "legacy", Record<Locale, string>> = {
  guest: {
    en: "Slack guests can use Waka once a team admin invites them with the email address they use in Slack.",
    zh: "访客要先由团队管理员用你在 Slack 的邮箱邀请，才能用 Waka。",
    "pt-BR": "Convidados do Slack podem usar a Waka depois que um admin da equipe os convidar com o e-mail que usam no Slack.",
    de: "Slack-Gäste können Waka nutzen, sobald ein Team-Admin sie mit ihrer E-Mail-Adresse aus Slack einlädt.",
  },
  outside: {
    en: "Waka can't answer you in this channel right now. Please contact the team that invited you.",
    zh: "Waka 暂时不能在这个频道里回答你。请联系邀请你的团队。",
    "pt-BR": "A Waka não pode responder a você neste canal agora. Fale com a equipe que convidou você.",
    de: "Waka kann Ihnen in diesem Kanal gerade nicht antworten. Bitte wenden Sie sich an das Team, das Sie eingeladen hat.",
  },
  removed: {
    en: "You're no longer on the team that uses Waka here. If you should have access, ask a team admin to invite you again.",
    zh: "你已经不在这里使用 Waka 的团队里。如果你应该有权限，请找团队管理员重新邀请你。",
    "pt-BR": "Você não faz mais parte da equipe que usa a Waka aqui. Se deveria ter acesso, peça a um admin da equipe que convide você de novo.",
    de: "Sie gehören nicht mehr zu dem Team, das Waka hier nutzt. Wenn Sie Zugriff haben sollten, bitten Sie einen Team-Admin, Sie erneut einzuladen.",
  },
  noTeam: {
    en: "You're not on a team that uses Waka right now. If you should have access, ask a team admin to invite you.",
    zh: "你目前不在使用 Waka 的团队里。如果你应该有权限，请找团队管理员邀请你。",
    "pt-BR": "No momento, você não faz parte de uma equipe que usa a Waka. Se deveria ter acesso, peça a um admin da equipe que convide você.",
    de: "Sie gehören derzeit zu keinem Team, das Waka nutzt. Wenn Sie Zugriff haben sollten, bitten Sie einen Team-Admin, Sie einzuladen.",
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

/** What a team member can do while Waka is paused in external channels. Everyone else gets `SLACK_REFUSAL.outside`. */
export const SLACK_PAUSED: Record<Locale, { admin(settings?: string): string; member(admins: string): string }> = {
  en: {
    admin: settings => `You can turn it back on in ${settings ? `<${settings}|Chat apps>` : "Chat apps"} → Slack.`,
    member: admins => `Ask ${admins ? `an admin (${admins})` : "a team admin"} to turn it back on.`,
  },
  zh: {
    admin: settings => `你可以在${settings ? ` <${settings}|聊天应用> ` : "聊天应用 "}→ Slack 里重新开启。`,
    member: admins => `请找${admins ? `管理员（${admins}）` : "团队管理员"}重新开启。`,
  },
  "pt-BR": {
    admin: settings => `Você pode reativá-la em ${settings ? `<${settings}|Apps de mensagem>` : "Apps de mensagem"} → Slack.`,
    member: admins => `Peça a um admin${admins ? ` (${admins})` : " da equipe"} para reativá-la.`,
  },
  de: {
    admin: settings => `Sie können Waka unter ${settings ? `<${settings}|Chat-Apps>` : "Chat-Apps"} → Slack wieder einschalten.`,
    member: admins => `Bitten Sie ${admins ? `einen Admin (${admins})` : "einen Team-Admin"}, Waka wieder einzuschalten.`,
  },
};

const GUEST_ADMINS: Record<Locale, (admins: string) => string> = {
  en: admins => ` Your admins: ${admins}`,
  zh: admins => `管理员：${admins}`,
  "pt-BR": admins => ` Seus admins: ${admins}`,
  de: admins => ` Ihre Admins: ${admins}`,
};

/** For a guest of the team's own workspace, in a message only they read. */
export function slackGuestRefusal(locale: Locale, admins: string) {
  return SLACK_REFUSAL.guest[locale] + (admins && GUEST_ADMINS[locale](admins));
}

const refusals = new Set([...Object.values(SLACK_REFUSAL), ...Object.values(SLACK_EXTERNAL_NOTICE)].flatMap(copy => Object.values(copy)));
const guest = Object.values(SLACK_REFUSAL.guest);
// Threads still hold the wording of earlier versions.
const EARLIER = /^(?:Slack guests need a verified Waka team account|Slack 访客需要拥有同邮箱的已验证 Waka 团队账号|Convidados do Slack precisam de uma conta de equipe verificada|Slack-Gäste benötigen ein verifiziertes Waka-Teamkonto|Hi! Waka is currently set to respond to team members only|你好！Waka 当前在此频道仅响应本团队成员|Olá! A Waka está configurada para responder apenas a membros|Hallo! Waka antwortet in diesem Kanal derzeit nur Teammitgliedern)/;

export function isSlackRefusal(text: unknown): boolean {
  return typeof text === "string" && (EARLIER.test(text) || guest.some(copy => text.startsWith(copy)) ||
    refusals.has(text.replace(/<@[UW][A-Z0-9]+(?:\|[^>]*)?>(?: <@[UW][A-Z0-9]+(?:\|[^>]*)?>)*/, "<@USER>")));
}
