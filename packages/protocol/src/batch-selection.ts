import { splitDetails } from "./approval-details";
import type { Locale } from "./locale";
import { shownPart } from "./shown-part";

const messageCopy = {
  en: { send: "Send selected", deny: "Deny all", sent: "Send items", hint: "Reply with the numbers to send, e.g. 1,3,5, or ALL / NONE." },
  zh: { send: "发送所选项", deny: "全部拒绝", sent: "发送所选序号", hint: "回复要发送的序号，例如 1,3,5；也可以回复 ALL（全部）或 NONE（全部拒绝）。" },
  "pt-BR": { send: "Enviar selecionados", deny: "Recusar todos", sent: "Enviar itens", hint: "Responda com os números a enviar, por exemplo 1,3,5, ou ALL / NONE." },
  de: { send: "Ausgewählte senden", deny: "Alle ablehnen", sent: "Auswahl senden:", hint: "Antworten Sie mit den Nummern, die gesendet werden sollen, zum Beispiel 1,3,5, oder mit ALL (alle) / NONE (keine)." },
} satisfies Record<Locale, Record<string, string>>;

const fileCopy = {
  en: { send: "Write selected files", apply: "Apply selected changes", sent: "Apply items", hint: "Reply with the file numbers, e.g. 1,3,5, or ALL / NONE." },
  zh: { send: "写入所选文件", apply: "应用所选更改", sent: "应用所选序号", hint: "回复文件序号，例如 1,3,5；也可以回复 ALL（全部）或 NONE（全部拒绝）。" },
  "pt-BR": { send: "Gravar arquivos selecionados", apply: "Aplicar alterações selecionadas", sent: "Aplicar itens", hint: "Responda com os números dos arquivos, por exemplo 1,3,5, ou ALL / NONE." },
  de: { send: "Ausgewählte Dateien schreiben", apply: "Ausgewählte Änderungen anwenden", sent: "Auswahl anwenden:", hint: "Antworten Sie mit den Dateinummern, z. B. 1,3,5, oder mit ALL (alle) / NONE (keine)." },
};

const fileTitles = [
  ["en", /^Write (\d+) files to .+\?$/, /^Change (\d+) files in .+\?$/],
  ["zh", /^(?:用 .+ 账号)?向 .+ 写入 (\d+) 个文件？$/, /^(?:用 .+ 账号)?更改 .+ 中的 (\d+) 个文件？$/],
  ["pt-BR", /^Gravar (\d+) arquivos em .+\?$/, /^Alterar (\d+) arquivos em .+\?$/],
  ["de", /^(\d+) Dateien in .+ schreiben\?$/, /^(\d+) Dateien in .+ ändern\?$/],
] as const;

export function fileBatchTitle(prompt: string) {
  const title = prompt.split("\n", 1)[0]!;
  for (const [locale, write, change] of fileTitles) {
    const match = write.exec(title) ?? change.exec(title);
    if (match) return { locale, count: Number(match[1]), changes: change.test(title) };
  }
}

export function batchCopy(heading: string, locale: Locale) {
  const files = fileBatchTitle(heading);
  const copy = messageCopy[locale];
  if (!files) return copy;
  const file = fileCopy[locale];
  return { ...copy, ...file, send: files.changes ? file.apply : file.send };
}

/**
 * A line break inside one web row. The row stays a single prompt line, so no line of a message can add, end or hide an
 * item. Shown content never contains it, because web rows escape every "<" and ">".
 */
export const ROW_BREAK = "<br>";

export function batchRows(prompt: string) {
  const lines = splitDetails(prompt).card.trim().split(/\n+/);
  if (shownPart(prompt)) lines.pop();
  const heading = lines.shift() ?? "";
  const count = heading.match(/^(?:Send (\d+) emails|Proceed with these (\d+) actions|Enviar (\d+) e-mails|Realizar estas (\d+) ações)\b/) ??
    heading.match(/^(?:(\d+) E-Mails(?: .+)? senden|Diese (\d+) Aktionen(?: .+)? ausführen)\?$/) ??
    heading.match(/(?:发送 (\d+) 封邮件|执行以下 (\d+) 项操作)？$/);
  const size = fileBatchTitle(heading)?.count ?? Number(count?.slice(1).find(Boolean));
  // Common details and the Slack account notice both belong to the pinned heading.
  const details = [heading];
  while (details.length <= 2 && lines.length && !/^[-*•] /.test(lines[0]!)) details.push(lines.shift()!);
  if (lines.length < 2 || lines.length > 20 || size !== lines.length) return null;
  if (!lines.every(line => /^[-*•] /.test(line))) return null;
  return { heading: details.join("\n"), rows: lines.map(line => line.slice(2)) };
}

export function whatsappBatchText(heading: string, rows: readonly string[], locale: Locale) {
  return [heading, ...rows.map((row, index) => `${index + 1}. ${row}`), "", batchCopy(heading, locale).hint].join("\n");
}

/** One-based positions in the immutable presented list. Invalid input never means "all". */
export function selectedIndices(reply: unknown, count: number): number[] | null {
  if (typeof reply !== "string" || count < 2 || count > 20) return null;
  const value = reply.trim();
  if (/^all$/i.test(value)) return Array.from({ length: count }, (_, i) => i + 1);
  if (/^none$/i.test(value)) return [];
  if (!/^[1-9]\d?(?:\s*[,，]\s*[1-9]\d?)*$/.test(value)) return null;
  const indices = value.split(/[,，]/).map(Number);
  return indices.every(i => i <= count) && new Set(indices).size === indices.length ? indices.sort((a, b) => a - b) : null;
}

/**
 * The one-based positions an answered web card sent, from the label its history keeps. Null when nobody chose on the card:
 * typed words, even "Approve", are a message that voids it and send nothing.
 */
export function answeredIndices(label: string | null | undefined, card: { heading: string; rows: readonly string[] }, locale: Locale) {
  const copy = batchCopy(card.heading, locale);
  if (label === copy.deny) return [];
  return label?.startsWith(copy.sent + " ") ? selectedIndices(label.slice(copy.sent.length), card.rows.length) : null;
}

/** Preserve the exact rows used for the selection check. Decode only in the batch reader. */
export function webBatchPrompt(id: string, prompt: string) {
  if (!prompt.includes("<!--")) return `<!--waka-batch:${id}-->\n${prompt}`;
  return `<!--waka-batch:${id} quoted-comments-->\n${prompt.replaceAll("&", "&amp;").replaceAll("<!--", "&lt;!--")}`;
}

export function webBatchCard(body: string) {
  const marker = /<!--waka-batch:([A-Za-z0-9_.-]+)( quoted-comments)?-->\s*\n/.exec(body);
  if (!marker) return null;
  const raw = body.slice(marker.index + marker[0].length);
  const card = batchRows(marker[2] ? raw.replaceAll("&lt;!--", "<!--").replaceAll("&amp;", "&") : raw);
  return card && { ...card, id: marker[1]!, intro: body.slice(0, marker.index).trim() };
}
