import de from "../messages/de.json";
import en from "../messages/en.json";
import pt from "../messages/pt-BR.json";
import zh from "../messages/zh.json";
import { deliveryChannelName, type DeliveryChannel } from "./channels-data";
import type { Locale } from "./locale";

/** Display data only. Never send a stored chat address (which can include a phone number or Teams identity) to the browser. */
export type ReminderRoom = { name?: string; thread: boolean; current?: boolean; preview?: boolean; group?: boolean };

export const reminderCopy = {
  en: en.ScheduledTasks, zh: zh.ScheduledTasks, "pt-BR": pt.ScheduledTasks, de: de.ScheduledTasks,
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
