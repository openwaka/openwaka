import { deliveryChannelName, type DeliveryChannel } from "./channels-data";
import type { Locale } from "./locale";

/** Display data only. Never send a stored chat address (which can include a phone number or Teams identity) to the browser. */
export type ReminderRoom = { name?: string; thread: boolean; current?: boolean; preview?: boolean; group?: boolean };

export const reminderCopy = {
  en: {
    firstRun: "First run {time}",
    privateWeb: "Private Web chat with Setall",
    mainWeb: "Main web chat with Setall",
    privateChat: "Private {app} chat with Setall",
    thread: "original thread",
    current: "this thread",
    post: "new top-level channel post",
    teamsPost: "new Teams message on each run",
    group: "group chat",
    channel: "channel",
    preview: "First sent to the creator’s Slack DM for review",
  },
  zh: {
    firstRun: "首次运行 {time}",
    privateWeb: "Setall 网页私聊",
    mainWeb: "Setall 网页主聊天",
    privateChat: "与 Setall 的 {app} 私聊",
    thread: "原消息串",
    current: "本消息串",
    post: "频道顶层新消息",
    teamsPost: "每次运行发一条新的 Teams 消息",
    group: "群聊",
    channel: "频道",
    preview: "先发到创建者的 Slack 私聊，确认后再发布",
  },
  "pt-BR": {
    firstRun: "Primeira execução {time}",
    privateWeb: "Conversa privada com o Setall no Chat na web",
    mainWeb: "Conversa principal com o Setall no Chat na web",
    privateChat: "Conversa privada com o Setall no {app}",
    thread: "tópico original",
    current: "neste tópico",
    post: "nova mensagem no canal",
    teamsPost: "nova mensagem no Teams a cada execução",
    group: "chat em grupo",
    channel: "canal",
    preview: "Primeiro por mensagem direta no Slack para a revisão de quem criou a automação",
  },
  de: {
    firstRun: "Erste Ausführung {time}",
    privateWeb: "Privater Chat mit Setall über Web-Chat",
    mainWeb: "Hauptchat mit Setall über Web-Chat",
    privateChat: "Privater Chat mit Setall über {app}",
    thread: "ursprünglicher Thread",
    current: "dieser Thread",
    post: "neuer Beitrag im Kanal",
    teamsPost: "bei jeder Ausführung eine neue Teams-Nachricht",
    group: "Gruppenchat",
    channel: "Kanal",
    preview: "Zuerst zur Prüfung per Slack-Direktnachricht an die Person, die die Automatisierung erstellt hat",
  },
};

export function reminderDestination(channel: DeliveryChannel, locale: Locale, room?: ReminderRoom, creator?: string | null) {
  const copy = reminderCopy[locale];
  const app = deliveryChannelName(channel, locale);
  if (!room) {
    const chat = channel === "web" ? copy.privateWeb : copy.privateChat.replace("{app}", app);
    return creator ? `${chat} (${creator})` : chat;
  }
  const name = room.name || (room.group ? copy.group : copy.channel);
  if (room.group && channel !== "teams" && !room.thread) return `${app} · ${name}`;
  const where = room.thread ? (room.current ? copy.current : copy.thread) : channel === "teams" ? copy.teamsPost : copy.post;
  return `${app} · ${name} (${where})${room.preview ? " · " + copy.preview : ""}`;
}
