import type { ConnectionAccount } from "@waka/db";

import type { Locale } from "../../lib/locale";
import { cardValue } from "./approval-card-fields";
import { formatProviderName } from "./connected-summary";
import { connectorToolName, words } from "./connector-approval";
import { actions, cardFields, cardText, eventFields, fieldNames, scopeNames, sharedByNames } from "./connector-approval-copy";
import { consentRule, type ConsentFields } from "./scheduled-consent";

type Words = Record<Locale, string>;

/** One approved action as the card shows it. */
export type ShownConsent = ConsentFields & {
  action: Record<string, unknown>;
  actionId: string;
  account: Pick<ConnectionAccount, "provider" | "label" | "scope" | "sharedBy">;
};

const heading: Words = {
  en: "After you approve, this task will do the following without asking again, possibly more than once per run:",
  zh: "批准后，这个任务每次运行都会直接做下面的事，可能不止一次，不再问你：",
  "pt-BR": "Depois que você aprovar, esta tarefa fará o seguinte sem perguntar de novo, talvez mais de uma vez por execução:",
  de: "Nach der Freigabe führt diese Aufgabe Folgendes aus, ohne erneut zu fragen, eventuell mehrmals pro Ausführung:",
};
const filledIn: Words = {
  en: "Setall fills in on each run", zh: "每次运行时由 Setall 填写", "pt-BR": "A Setall preenche a cada execução", de: "Setall füllt bei jeder Ausführung aus",
};
const channelName: Words = { en: "Channel", zh: "频道", "pt-BR": "Canal", de: "Kanal" };
const goesTo: Words = {
  en: "The chat this account posts to", zh: "这个账号对应的聊天", "pt-BR": "O chat em que esta conta publica", de: "Der Chat, in dem dieses Konto postet",
};
const names: Record<string, Words> = {
  cc: fieldNames.cc, bcc: fieldNames.bcc, subject: fieldNames.subject, attachments: fieldNames.attachments, "channel id": channelName,
  ...Object.fromEntries(["to", "recipient email", "extra recipients", "to recipients", "to address", "to number"].map(name => [name, cardFields.to])),
  "cc recipients": fieldNames.cc, "cc address": fieldNames.cc, "bcc recipients": fieldNames.bcc, "bcc address": fieldNames.bcc,
  ...Object.fromEntries(["body", "message body", "text", "html", "content", "html content", "text content", "html body", "text body", "markdown", "comment", "rich text"].map(name => [name, cardFields.body])),
  ...eventFields, "start time": eventFields.start!, "end time": eventFields.end!,
};

const whoCanOpen: Words = { en: "Who can open it", zh: "谁可以打开", "pt-BR": "Quem pode abrir", de: "Wer es öffnen kann" };
const whatTheyCanDo: Words = { en: "What they can do", zh: "可以做什么", "pt-BR": "O que podem fazer", de: "Was sie tun können" };
const organization: Words = { en: "Everyone in the organization", zh: "组织里的所有人", "pt-BR": "Todos na organização", de: "Alle in der Organisation" };
const named: Words = { en: "Only the people named", zh: "仅限指定的人", "pt-BR": "Somente as pessoas indicadas", de: "Nur die genannten Personen" };
const view: Words = { en: "View", zh: "查看", "pt-BR": "Ver", de: "Ansehen" };
const edit: Words = { en: "Edit", zh: "编辑", "pt-BR": "Editar", de: "Bearbeiten" };
/** What the values allowed for sharing mean. Services use the same words in different fields: one's `type` is who can open a file, another's is what they can do. */
const access: Record<string, [Words, Words]> = {
  user: [whoCanOpen, named], users: [whoCanOpen, named], domain: [whoCanOpen, { en: "Everyone at the domain named", zh: "指定域名下的所有人", "pt-BR": "Todos no domínio indicado", de: "Alle in der genannten Domain" }], organization: [whoCanOpen, organization],
  group: [whoCanOpen, { en: "Everyone in the group named", zh: "指定群组里的所有人", "pt-BR": "Todos no grupo indicado", de: "Alle in der genannten Gruppe" }],
  reader: [whatTheyCanDo, view], view: [whatTheyCanDo, view], writer: [whatTheyCanDo, edit], edit: [whatTheyCanDo, edit],
  commenter: [whatTheyCanDo, { en: "Comment", zh: "评论", "pt-BR": "Comentar", de: "Kommentieren" }],
};

const label = (field: string, locale: Locale) => {
  const name = words(field);
  return Object.hasOwn(names, name) ? names[name]![locale] : name || field;
};

/** One approved action in words: what it does with which account, then each fixed input and what a run fills in. */
export function consentLines({ action, actionId, account, fixed, variable }: ShownConsent, locale: Locale, channel: string) {
  const show = (text: string) => cardText(text, channel);
  const colon = locale === "zh" ? "：" : ": ";
  const rule = consentRule(actionId);
  const name = !rule || rule.kind === "change" ? connectorToolName(action, actionId) : actions[rule.kind][locale];
  const owner = account.sharedBy ? sharedByNames[locale](account.sharedBy) : scopeNames[account.scope][locale];
  return [
    `${show(formatProviderName(account.provider))} · ${show(name)} · ${show(`${account.label} (${owner})`)}`,
    ...(rule?.kind === "message" && !rule.target ? [cardFields.to[locale] + colon + goesTo[locale]] : []),
    ...Object.entries(fixed).map(([field, value]) => {
      const meaning = rule?.kind === "share" && Object.hasOwn(rule.fixedValues ?? {}, field) ? access[String(value)] : undefined;
      // The service's own word stays visible, because that is what is stored.
      return meaning ? `${meaning[0][locale]}${colon}${meaning[1][locale]} (${String(value)})` : show(label(field, locale)) + colon + show(cardValue(value, locale, field));
    }),
    ...(variable.length ? [filledIn[locale] + colon + variable.map(field => show(label(field, locale))).join(locale === "zh" ? "、" : ", ")] : []),
  ];
}

/** The part of a task's card that names what its runs do without asking. It comes last, so no text of the task can follow it. */
export function consentSection(consents: readonly ShownConsent[], locale: Locale, channel: string): string[] {
  return consents.length ? [heading[locale], ...consents.flatMap(consent => {
    const [name, ...rest] = consentLines(consent, locale, channel);
    return ["• " + name, ...rest];
  })] : [];
}

export function hasConsentSection(prompt: string) {
  const lines = prompt.split(/\r?\n/);
  return Object.values(heading).some(text => lines.includes(text));
}
