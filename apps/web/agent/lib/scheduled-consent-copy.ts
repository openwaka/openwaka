import type { ConnectionAccount } from "@waka/db";

import type { Locale } from "../../lib/locale";
import { cardValue } from "./approval-card-fields";
import { formatProviderName } from "./connected-summary";
import { connectorToolName, words } from "./connector-approval";
import { actionNames, cardFields, cardText, eventFields, fieldNames, scopeNames, sharedByNames } from "./connector-approval-copy";
import { decidesAudience, type ConsentFields, type ConsentKind } from "./scheduled-consent";

type Words = Record<Locale, string>;

/** One approved action as the card shows it. */
export type ShownConsent = ConsentFields & {
  kind: ConsentKind;
  action: Record<string, unknown>;
  actionId: string;
  account: Pick<ConnectionAccount, "provider" | "label" | "scope" | "sharedBy">;
};

const heading: Words = {
  en: "After you approve, this task will do the following without asking again:",
  zh: "批准后，这个任务会直接做下面的事，不再问你：",
  "pt-BR": "Depois que você aprovar, esta tarefa fará o seguinte sem perguntar de novo:",
  de: "Nach der Freigabe führt diese Aufgabe Folgendes aus, ohne erneut zu fragen:",
};
const filledIn: Words = {
  en: "Waka fills in on each run", zh: "每次运行时由 Waka 填写", "pt-BR": "A Waka preenche a cada execução", de: "Waka füllt bei jeder Ausführung aus",
};
const forwardName: Words = { en: "Forward a message", zh: "转发消息", "pt-BR": "Encaminhar uma mensagem", de: "Nachricht weiterleiten" };

const channelName: Words = { en: "Channel", zh: "频道", "pt-BR": "Canal", de: "Kanal" };
const names: Record<string, Words> = {
  to: cardFields.to, cc: fieldNames.cc, bcc: fieldNames.bcc, subject: fieldNames.subject, attachments: fieldNames.attachments,
  ...Object.fromEntries(["recipient", "recipients", "recipient email", "recipient emails", "to recipients", "to email", "to emails"].map(name => [name, cardFields.to])),
  "cc recipients": fieldNames.cc, "bcc recipients": fieldNames.bcc,
  ...Object.fromEntries(["body", "text", "message", "content", "html", "message text", "message body"].map(name => [name, cardFields.body])),
  channel: channelName, "channel id": channelName, "channel name": channelName,
  ...eventFields, guests: eventFields.attendees!, invitees: eventFields.attendees!,
};

const whoCanOpen: Words = { en: "Who can open it", zh: "谁可以打开", "pt-BR": "Quem pode abrir", de: "Wer es öffnen kann" };
const whatTheyCanDo: Words = { en: "What they can do", zh: "可以做什么", "pt-BR": "O que podem fazer", de: "Was sie tun können" };
const openTo: [RegExp, Words][] = [
  [/^(?:anyone|anonymous|public|everyone)$/, { en: "Anyone with the link", zh: "任何有链接的人", "pt-BR": "Qualquer pessoa com o link", de: "Alle mit dem Link" }],
  [/^(?:organi[sz]ation|company|domain|tenant)$/, { en: "Everyone in the organization", zh: "组织里的所有人", "pt-BR": "Todos na organização", de: "Alle in der Organisation" }],
  [/^(?:users?|specific|restricted|people|existing ?access)$/, { en: "Only the people named", zh: "仅限指定的人", "pt-BR": "Somente as pessoas indicadas", de: "Nur die genannten Personen" }],
];
const allowed: [RegExp, Words][] = [
  [/^(?:view|viewer|read|reader)$/, { en: "View", zh: "查看", "pt-BR": "Ver", de: "Ansehen" }],
  [/^(?:comment|commenter)$/, { en: "Comment", zh: "评论", "pt-BR": "Comentar", de: "Kommentieren" }],
  [/^(?:edit|editor|write|writer)$/, { en: "Edit", zh: "编辑", "pt-BR": "Editar", de: "Bearbeiten" }],
  [/^owner$/, { en: "Own it", zh: "成为所有者", "pt-BR": "Ser proprietário", de: "Besitzen" }],
];

const label = (field: string, locale: Locale) => {
  const name = words(field);
  return Object.hasOwn(names, name) ? names[name]![locale] : name || field;
};

/** Services use the same words in different fields: one's `type` is who can open a file, another's is what they can do. */
function accessLine(value: unknown, locale: Locale): [string, string] | null {
  for (const [title, options] of [[whoCanOpen, openTo], [whatTheyCanDo, allowed]] as const) {
    const match = options.find(([pattern]) => pattern.test(words(value)));
    // The service's own word stays visible, because that is what is stored.
    if (match) return [title[locale], `${match[1][locale]} (${String(value)})`];
  }
  return null;
}

function consentLines({ kind, action, actionId, account, fixed, variable }: ShownConsent, locale: Locale, channel: string) {
  const show = (text: string) => cardText(text, channel);
  const colon = locale === "zh" ? "：" : ": ";
  const name = kind === "forward" ? forwardName[locale] : kind === "change" || kind === "update" || kind === "read" ? connectorToolName(action, actionId) : actionNames[kind][locale];
  const owner = account.sharedBy ? sharedByNames[locale](account.sharedBy) : scopeNames[account.scope][locale];
  return [
    `• ${show(formatProviderName(account.provider))} · ${show(name)} · ${show(`${account.label} (${owner})`)}`,
    ...Object.entries(fixed).map(([field, value]) => {
      const line = kind === "share" && decidesAudience(field) ? accessLine(value, locale) : null;
      return line ? show(line[0]) + colon + show(line[1]) : show(label(field, locale)) + colon + show(cardValue(value, locale, field));
    }),
    ...(variable.length ? [filledIn[locale] + colon + variable.map(field => show(label(field, locale))).join(locale === "zh" ? "、" : ", ")] : []),
  ];
}

/** The part of a task's card that names what its runs do without asking. It comes last, so no text of the task can follow it. */
export function consentSection(consents: readonly ShownConsent[], locale: Locale, channel: string): string[] {
  return consents.length ? [heading[locale], ...consents.flatMap(consent => consentLines(consent, locale, channel))] : [];
}

export function hasConsentSection(prompt: string) {
  const lines = prompt.split(/\r?\n/);
  return Object.values(heading).some(text => lines.includes(text));
}
