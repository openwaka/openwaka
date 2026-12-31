import type { Locale } from "./locale";

export const slackReplyCopy: Record<Locale, {
  title: string; thisChannel: string; on: string; off: string; cost: string;
  allTitle: string; allNote: string; keepOwn: string; thisKeepsOwn: string; replies: string; needsMention: string; exception: string;
}> = {
  en: {
    title: "Reply without an @mention", thisChannel: "Reply without an @mention in this channel", on: "On", off: "Off",
    cost: "Every new message uses credits, even when Setall decides not to reply. Clear small talk and announcements only cost a quick check. Channels with guests don't qualify.",
    allTitle: "Reply without an @mention in all internal channels",
    allNote: "Includes channels Setall joins later. Channels with guests or people outside your company still need an @mention. Every new message uses credits, even when Setall doesn't reply. Clear small talk and announcements only cost a quick check.",
    keepOwn: "Channels that keep their own setting",
    thisKeepsOwn: "This channel keeps its own setting",
    replies: "No @mention needed", needsMention: "Needs an @mention", exception: "Exception",
  },
  zh: {
    title: "无需 @ 也能回复", thisChannel: "本频道无需 @ 也能回复", on: "开启", off: "关闭",
    cost: "每条新消息都会消耗积分，即使 Setall 最后决定不回复。明显的闲聊和公告只需快速判断，消耗很少。有访客的频道不生效。",
    allTitle: "所有内部频道无需 @ 也能回复",
    allNote: "包括 Setall 以后加入的频道。有访客或公司外部人员的频道仍然需要 @。每条新消息都会消耗积分，即使 Setall 没有回复。明显的闲聊和公告只需快速判断，消耗很少。",
    keepOwn: "保留单独设置的频道",
    thisKeepsOwn: "本频道仍按单独设置",
    replies: "无需 @", needsMention: "需要 @", exception: "单独设置",
  },
  "pt-BR": {
    title: "Responder sem @menção", thisChannel: "Responder sem @menção neste canal", on: "Ativado", off: "Desativado",
    cost: "Toda nova mensagem consome créditos, mesmo quando a Setall decide não responder. Conversa informal e avisos evidentes custam só uma verificação rápida. Não vale em canais com convidados.",
    allTitle: "Responder sem @menção em todos os canais internos",
    allNote: "Inclui os canais em que a Setall entrar depois. Canais com convidados ou pessoas de fora da empresa continuam exigindo @menção. Toda nova mensagem consome créditos, mesmo quando a Setall não responde. Conversa informal e avisos evidentes custam só uma verificação rápida.",
    keepOwn: "Canais que mantêm a própria configuração",
    thisKeepsOwn: "Este canal mantém a própria configuração",
    replies: "Sem @menção", needsMention: "Exige @menção", exception: "Exceção",
  },
  de: {
    title: "Ohne @Erwähnung antworten", thisChannel: "In diesem Kanal ohne @Erwähnung antworten", on: "Ein", off: "Aus",
    cost: "Jede neue Nachricht kostet Credits, auch wenn Setall nicht antwortet. Eindeutiger Smalltalk und Ankündigungen kosten nur eine kurze Prüfung. Kanäle mit Gästen sind ausgenommen.",
    allTitle: "In allen internen Kanälen ohne @Erwähnung antworten",
    allNote: "Gilt auch für Kanäle, denen Setall später beitritt. Kanäle mit Gästen oder Personen außerhalb Ihres Unternehmens brauchen weiterhin eine @Erwähnung. Jede neue Nachricht kostet Credits, auch wenn Setall nicht antwortet. Eindeutiger Smalltalk und Ankündigungen kosten nur eine kurze Prüfung.",
    keepOwn: "Kanäle mit eigener Einstellung",
    thisKeepsOwn: "Dieser Kanal behält seine eigene Einstellung",
    replies: "Ohne @Erwähnung", needsMention: "Nur mit @Erwähnung", exception: "Ausnahme",
  },
};
