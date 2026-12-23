import type { Locale } from "./locale";

export const slackReplyCopy: Record<Locale, { title: string; on: string; off: string; cost: string }> = {
  en: {
    title: "Reply without an @mention", on: "On", off: "Off",
    cost: "Waka reads every new message in this channel. Each one uses credits even when Waka stays silent.",
  },
  zh: {
    title: "无需 @ 也能回复", on: "开启", off: "关闭",
    cost: "Waka 会阅读这个频道的每条新消息，即使不回复，每条也会消耗积分。",
  },
  "pt-BR": {
    title: "Responder sem @menção", on: "Ativado", off: "Desativado",
    cost: "A Waka lê cada nova mensagem neste canal. Cada uma consome créditos mesmo quando a Waka não responde.",
  },
  de: {
    title: "Ohne @Erwähnung antworten", on: "Ein", off: "Aus",
    cost: "Waka liest jede neue Nachricht in diesem Kanal. Jede kostet Credits, auch wenn Waka nicht antwortet.",
  },
};
