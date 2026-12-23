import type { Locale } from "./locale";

export const slackReplyCopy: Record<Locale, { title: string; on: string; off: string; cost: string }> = {
  en: {
    title: "Reply without an @mention", on: "On", off: "Off",
    cost: "Waka skips clear small talk and announcements for free. Every other new message uses credits, even when Waka decides not to reply. Channels with guests don't qualify.",
  },
  zh: {
    title: "无需 @ 也能回复", on: "开启", off: "关闭",
    cost: "明显的闲聊和公告会直接跳过，不消耗积分。其他新消息 Waka 都会细读并消耗积分，即使最后决定不回复。有访客的频道不生效。",
  },
  "pt-BR": {
    title: "Responder sem @menção", on: "Ativado", off: "Desativado",
    cost: "A Waka ignora conversa informal e avisos evidentes sem custo. Todas as outras novas mensagens consomem créditos, mesmo quando ela decide não responder. Não vale em canais com convidados.",
  },
  de: {
    title: "Ohne @Erwähnung antworten", on: "Ein", off: "Aus",
    cost: "Waka überspringt eindeutigen Smalltalk und Ankündigungen kostenlos. Jede andere neue Nachricht kostet Credits, auch wenn Waka nicht antwortet. Kanäle mit Gästen sind ausgenommen.",
  },
};
