import type { Locale } from "./locale";

export const slackReplyCopy: Record<Locale, {
  title: string; thisChannel: string; on: string; off: string; cost: string;
  allTitle: string; allNote: string; keepOwn: string; thisKeepsOwn: string; replies: string; needsMention: string; exception: string;
}> = {
  en: {
    title: "Reply without an @mention", thisChannel: "Reply without an @mention in this channel", on: "On", off: "Off",
    cost: "Waka skips clear small talk and announcements for free. Every other new message uses credits, even when Waka decides not to reply. Channels with guests don't qualify.",
    allTitle: "Reply without an @mention in all internal channels",
    allNote: "Includes channels Waka joins later. Channels with guests or people outside your company still need an @mention. Clear small talk and announcements are skipped for free. Every other new message uses credits, even when Waka doesn't reply.",
    keepOwn: "Channels that keep their own setting",
    thisKeepsOwn: "This channel keeps its own setting",
    replies: "No @mention needed", needsMention: "Needs an @mention", exception: "Exception",
  },
  zh: {
    title: "无需 @ 也能回复", thisChannel: "本频道无需 @ 也能回复", on: "开启", off: "关闭",
    cost: "明显的闲聊和公告会直接跳过，不消耗积分。其他新消息 Waka 都会细读并消耗积分，即使最后决定不回复。有访客的频道不生效。",
    allTitle: "所有内部频道无需 @ 也能回复",
    allNote: "包括 Waka 以后加入的频道。有访客或公司外部人员的频道仍然需要 @。明显的闲聊和公告会直接跳过，不消耗积分。其他新消息都会消耗积分，即使 Waka 没有回复。",
    keepOwn: "保留单独设置的频道",
    thisKeepsOwn: "本频道仍按单独设置",
    replies: "无需 @", needsMention: "需要 @", exception: "单独设置",
  },
  "pt-BR": {
    title: "Responder sem @menção", thisChannel: "Responder sem @menção neste canal", on: "Ativado", off: "Desativado",
    cost: "A Waka ignora conversa informal e avisos evidentes sem custo. Todas as outras novas mensagens consomem créditos, mesmo quando ela decide não responder. Não vale em canais com convidados.",
    allTitle: "Responder sem @menção em todos os canais internos",
    allNote: "Inclui os canais em que a Waka entrar depois. Canais com convidados ou pessoas de fora da empresa continuam exigindo @menção. Conversa informal e avisos evidentes são ignorados sem custo. Todas as outras novas mensagens consomem créditos, mesmo quando a Waka não responde.",
    keepOwn: "Canais que mantêm a própria configuração",
    thisKeepsOwn: "Este canal mantém a própria configuração",
    replies: "Sem @menção", needsMention: "Exige @menção", exception: "Exceção",
  },
  de: {
    title: "Ohne @Erwähnung antworten", thisChannel: "In diesem Kanal ohne @Erwähnung antworten", on: "Ein", off: "Aus",
    cost: "Waka überspringt eindeutigen Smalltalk und Ankündigungen kostenlos. Jede andere neue Nachricht kostet Credits, auch wenn Waka nicht antwortet. Kanäle mit Gästen sind ausgenommen.",
    allTitle: "In allen internen Kanälen ohne @Erwähnung antworten",
    allNote: "Gilt auch für Kanäle, denen Waka später beitritt. Kanäle mit Gästen oder Personen außerhalb Ihres Unternehmens brauchen weiterhin eine @Erwähnung. Eindeutiger Smalltalk und Ankündigungen werden kostenlos übersprungen. Jede andere neue Nachricht kostet Credits, auch wenn Waka nicht antwortet.",
    keepOwn: "Kanäle mit eigener Einstellung",
    thisKeepsOwn: "Dieser Kanal behält seine eigene Einstellung",
    replies: "Ohne @Erwähnung", needsMention: "Nur mit @Erwähnung", exception: "Ausnahme",
  },
};
