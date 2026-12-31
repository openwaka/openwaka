import { db } from "@waka/db";

import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { isLocale, type Locale } from "../../lib/locale";

const from = {
  en: (name: string) => `_From ${name} via Setall_`,
  zh: (name: string) => `_由 ${name} 通过 Setall 发送_`,
  "pt-BR": (name: string) => `_De ${name} via Setall_`,
  de: (name: string) => `_Von ${name} über Setall_`,
};

const ORIGIN: Record<Locale, { channel: (link: string) => string; hidden: string; thread: string }> = {
  en: { channel: link => `From a thread in ${link}`, hidden: "From a channel thread", thread: "Original thread" },
  zh: { channel: link => `来自 ${link} 的话题`, hidden: "来自一个频道的话题", thread: "原话题" },
  "pt-BR": { channel: link => `De uma conversa em ${link}`, hidden: "De uma conversa em um canal", thread: "Conversa original" },
  de: { channel: link => `Aus einem Thread in ${link}`, hidden: "Aus einem Thread in einem Kanal", thread: "Ursprünglicher Thread" },
};

/** A name or title that Waka puts into its own sentence, without anything Slack would format or notify. */
export const escapeName = (name: string) => name.replace(/\s+/g, " ").replace(/[\\`*_~<>[\]@]/g, "").trim().slice(0, 80);
/** The words on a link. */
export const linkText = (text: string) => text.replace(/[\\[\]<>|\s]+/g, " ").trim().slice(0, 120);

/** Where a DM was asked for. Without `channelName` the reader learns only that it was some channel. */
export function slackOriginLine(locale: Locale, origin: { channelName?: string; permalink?: string | null }) {
  const name = origin.channelName && "#" + linkText(origin.channelName);
  const line = name ? ORIGIN[locale].channel(origin.permalink ? `[${name}](${origin.permalink})` : name) : ORIGIN[locale].hidden;
  return `_${line}_`;
}

/** The link back to the thread that a private message is about. */
export const originalThreadLink = (locale: Locale, permalink: string) => `[${ORIGIN[locale].thread}](${permalink})`;

export function slackLabel(value?: string) {
  return value?.replace(/[<>\r\n\t]/g, " ").trim().slice(0, 100);
}

export async function slackSenderDetails(userId: string, text: string) {
  const sender = await db.query.user.findFirst({
    where: { id: userId }, columns: { name: true, locale: true },
  }).catch(() => null);
  const senderName = slackLabel(sender?.name);
  if (!senderName) return;
  return { senderName, locale: inferApprovalLocale(text, isLocale(sender?.locale) ? sender.locale : "en") };
}

export function slackAttribution(sender: { senderName: string; locale: Locale }) {
  return from[sender.locale](sender.senderName);
}
