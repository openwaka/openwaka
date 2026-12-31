import type { Locale } from "./locale";
import { SUPPORT_EMAIL } from "./support-email";

export const teamsAiNotice = {
  en: `Setall uses AI and can make mistakes. Check important information. To report an inappropriate reply, send the message link to ${SUPPORT_EMAIL}.`,
  zh: `Setall 是 AI 助手，回答可能有误。请核对重要信息。如需举报不当回复，请将消息链接发至 ${SUPPORT_EMAIL}。`,
  "pt-BR": `A Setall usa IA e pode errar. Confira as informações importantes. Para denunciar uma resposta inadequada, envie o link da mensagem para ${SUPPORT_EMAIL}.`,
  de: `Setall nutzt KI und kann Fehler machen. Prüfe wichtige Angaben. Um eine unangemessene Antwort zu melden, schicke den Nachrichtenlink an ${SUPPORT_EMAIL}.`,
} satisfies Record<Locale, string>;
