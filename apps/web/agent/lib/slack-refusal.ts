import type { Locale } from "../../lib/locale";

/** What Waka tells a sender it does not serve. A room can see some of these, so none names an admin or says who left a team. */
export const SLACK_REFUSAL: Record<"guest" | "outside" | "removed" | "noTeam" | "unknown" | "legacy", Record<Locale, string>> = {
  guest: {
    en: "Slack guests can use Setall once a team admin invites them with the email address they use in Slack.",
    zh: "访客要先由团队管理员用你在 Slack 的邮箱邀请，才能用 Setall。",
    "pt-BR": "Convidados do Slack podem usar a Setall depois que um admin da equipe os convidar com o e-mail que usam no Slack.",
    de: "Slack-Gäste können Setall nutzen, sobald ein Team-Admin sie mit ihrer E-Mail-Adresse aus Slack einlädt.",
  },
  outside: {
    en: "Setall can't answer you in this channel right now. Please contact the team that invited you.",
    zh: "Setall 暂时不能在这个频道里回答你。请联系邀请你的团队。",
    "pt-BR": "A Setall não pode responder a você neste canal agora. Fale com a equipe que convidou você.",
    de: "Setall kann Ihnen in diesem Kanal gerade nicht antworten. Bitte wenden Sie sich an das Team, das Sie eingeladen hat.",
  },
  removed: {
    en: "You're no longer on the team that uses Setall here. If you should have access, ask a team admin to invite you again.",
    zh: "你已经不在这里使用 Setall 的团队里。如果你应该有权限，请找团队管理员重新邀请你。",
    "pt-BR": "Você não faz mais parte da equipe que usa a Setall aqui. Se deveria ter acesso, peça a um admin da equipe que convide você de novo.",
    de: "Sie gehören nicht mehr zu dem Team, das Setall hier nutzt. Wenn Sie Zugriff haben sollten, bitten Sie einen Team-Admin, Sie erneut einzuladen.",
  },
  noTeam: {
    en: "You're not on a team that uses Setall right now. If you should have access, ask a team admin to invite you.",
    zh: "你目前不在使用 Setall 的团队里。如果你应该有权限，请找团队管理员邀请你。",
    "pt-BR": "No momento, você não faz parte de uma equipe que usa a Setall. Se deveria ter acesso, peça a um admin da equipe que convide você.",
    de: "Sie gehören derzeit zu keinem Team, das Setall nutzt. Wenn Sie Zugriff haben sollten, bitten Sie einen Team-Admin, Sie einzuladen.",
  },
  legacy: {
    en: "Setall can't reply to this Slack account.",
    zh: "Setall 无法回复这个 Slack 账号。",
    "pt-BR": "A Setall não pode responder a esta conta do Slack.",
    de: "Setall kann diesem Slack-Konto nicht antworten.",
  },
  unknown: {
    en: "I can't answer here yet. Please ask the team that added Setall to turn on outside access for this channel.",
    zh: "我暂时还不能在这里回答。请联系添加 Setall 的团队，为这个频道开启外部提问。",
    "pt-BR": "Ainda não posso responder aqui. Peça à equipe que adicionou a Setall para liberar perguntas de fora neste canal.",
    de: "Ich kann hier noch nicht antworten. Bitten Sie das Team, das Setall hinzugefügt hat, Fragen von außen in diesem Kanal zu erlauben.",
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
    en: "People outside the team can now mention <@USER> in this channel.",
    zh: "团队外的成员现在可以在这个频道 <@USER> 了。",
    "pt-BR": "Quem é de fora da equipe já pode mencionar <@USER> neste canal.",
    de: "Auch Personen außerhalb des Teams können jetzt <@USER> in diesem Kanal erwähnen.",
  },
  askAgain: {
    en: "People outside the team can now mention <@USER> in this channel. Please ask again.",
    zh: "团队外的成员现在可以在这个频道 <@USER> 了。请再问一次。",
    "pt-BR": "Quem é de fora da equipe já pode mencionar <@USER> neste canal. Faça sua pergunta de novo.",
    de: "Auch Personen außerhalb des Teams können jetzt <@USER> in diesem Kanal erwähnen. Bitte fragen Sie noch einmal.",
  },
  paused: {
    en: "Setall is paused in external Slack Connect channels for this workspace.",
    zh: "此工作区已暂停在外部 Slack Connect 频道中使用 Setall。",
    "pt-BR": "A Setall está pausada nos canais externos do Slack Connect deste espaço de trabalho.",
    de: "Setall ist in externen Slack-Connect-Kanälen dieses Workspaces pausiert.",
  },
};

/** What a team member can do while Waka is paused in external channels. Everyone else gets `SLACK_REFUSAL.outside`. */
export const SLACK_PAUSED: Record<Locale, { admin(settings: string): string; member(admins: string): string }> = {
  en: {
    admin: settings => `You can turn it back on in <${settings}|Chat apps> → Slack.`,
    member: admins => `Ask ${admins ? `an admin (${admins})` : "a team admin"} to turn it back on.`,
  },
  zh: {
    admin: settings => `你可以在 <${settings}|聊天应用> → Slack 里重新开启。`,
    member: admins => `请找${admins ? `管理员（${admins}）` : "团队管理员"}重新开启。`,
  },
  "pt-BR": {
    admin: settings => `Você pode reativá-la em <${settings}|Apps de mensagem> → Slack.`,
    member: admins => `Peça a um admin${admins ? ` (${admins})` : " da equipe"} para reativá-la.`,
  },
  de: {
    admin: settings => `Sie können Setall unter <${settings}|Chat-Apps> → Slack wieder einschalten.`,
    member: admins => `Bitten Sie ${admins ? `einen Admin (${admins})` : "einen Team-Admin"}, Setall wieder einzuschalten.`,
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

// Old bot notices must not count as replies that open a thread to follow-ups.
const bothNames = (copy: Record<Locale, string>) => Object.values(copy).flatMap(text => [text, text.replaceAll("Setall", "Waka")]);
const refusals = new Set([...Object.values(SLACK_REFUSAL), ...Object.values(SLACK_EXTERNAL_NOTICE)].flatMap(bothNames));
const guest = bothNames(SLACK_REFUSAL.guest);
// Threads still hold the wording of earlier versions.
const EARLIER = /^(?:Slack guests need a verified Waka team account|Slack 访客需要拥有同邮箱的已验证 Waka 团队账号|Convidados do Slack precisam de uma conta de equipe verificada|Slack-Gäste benötigen ein verifiziertes Waka-Teamkonto|Hi! Waka is currently set to respond to team members only|你好！Waka 当前在此频道仅响应本团队成员|Olá! A Waka está configurada para responder apenas a membros|Hallo! Waka antwortet in diesem Kanal derzeit nur Teammitgliedern)/;

export function isSlackRefusal(text: unknown): boolean {
  return typeof text === "string" && (EARLIER.test(text) || guest.some(copy => text.startsWith(copy)) ||
    refusals.has(text.replace(/@(?:Waka|Setall)\b/g, "<@USER>").replace(/<@[UW][A-Z0-9]+(?:\|[^>]*)?>(?: <@[UW][A-Z0-9]+(?:\|[^>]*)?>)*/, "<@USER>")));
}
