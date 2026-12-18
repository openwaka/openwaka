import { db } from "@waka/db";
import { isLocale, type Locale } from "../../lib/locale";

export const TEAMS_FOLLOW_GUIDANCE = "This is a reply without an @mention in a Teams thread you follow. " +
  "Respond only if addressed to you or following up on your work. Use no_reply when people are talking to each other.";

const help = {
  en: "I can answer questions, research topics, create Docs, analyze files and schedule tasks. Send me a private message or mention @Waka in this conversation.",
  zh: "我可以回答问题、查资料、写文档、分析文件和安排定时任务。直接私信我，或在会话中 @Waka 即可。",
  "pt-BR": "Posso responder a perguntas, pesquisar, criar documentos, analisar arquivos e agendar tarefas. Envie uma mensagem privada ou mencione @Waka aqui.",
  de: "Ich kann Fragen beantworten, recherchieren, Dokumente erstellen, Dateien analysieren und Aufgaben planen. Schreiben Sie mir direkt oder erwähnen Sie @Waka hier.",
};

export async function teamsLocale(organizationId: string): Promise<Locale> {
  const team = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { replyLanguage: true } });
  return isLocale(team?.replyLanguage) ? team.replyLanguage : "en";
}

export function teamsHelp(locale: Locale, name = "Waka", greeting = false) {
  const intro = { en: "Hi, I’m ", zh: "大家好，我是 ", "pt-BR": "Olá, sou ", de: "Hallo, ich bin " };
  return (greeting ? intro[locale] + name + "! " : "") + help[locale].replace("@Waka", () => "@" + name);
}
