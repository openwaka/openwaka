import type { Locale } from "./locale";
import { shownPart } from "./shown-part";

export const batchCopy = {
  en: { send: "Send selected", deny: "Deny all", sent: "Send items", hint: "Reply with the numbers to send, e.g. 1,3,5, or ALL / NONE." },
  zh: { send: "发送所选项", deny: "全部拒绝", sent: "发送所选序号", hint: "回复要发送的序号，例如 1,3,5；也可以回复 ALL（全部）或 NONE（全部拒绝）。" },
  "pt-BR": { send: "Enviar selecionados", deny: "Recusar todos", sent: "Enviar itens", hint: "Responda com os números a enviar, por exemplo 1,3,5, ou ALL / NONE." },
  de: { send: "Ausgewählte senden", deny: "Alle ablehnen", sent: "Auswahl senden:", hint: "Antworten Sie mit den Nummern, die gesendet werden sollen, zum Beispiel 1,3,5, oder mit ALL (alle) / NONE (keine)." },
} satisfies Record<Locale, Record<string, string>>;

export function batchRows(prompt: string) {
  const lines = prompt.trim().split(/\n+/);
  if (shownPart(prompt)) lines.pop();
  const heading = lines.shift() ?? "";
  const count = heading.match(/^(?:Send (\d+) emails|Proceed with these (\d+) actions|Enviar (\d+) e-mails|Realizar estas (\d+) ações)\b/) ??
    heading.match(/^(?:(\d+) E-Mails(?: .+)? senden|Diese (\d+) Aktionen(?: .+)? ausführen)\?$/) ??
    heading.match(/(?:发送 (\d+) 封邮件|执行以下 (\d+) 项操作)？$/);
  // Slack personal batches include a visibility notice between the heading and the selectable rows.
  const notice = lines.length && !/^[-*•] /.test(lines[0]!) ? lines.shift() : undefined;
  if (!count || lines.length < 2 || lines.length > 20 || Number(count.slice(1).find(Boolean)) !== lines.length) return null;
  if (!lines.every(line => /^[-*•] /.test(line))) return null;
  return { heading: notice ? heading + "\n" + notice : heading, rows: lines.map(line => line.slice(2)) };
}

export function whatsappBatchText(heading: string, rows: readonly string[], locale: Locale) {
  return [heading, ...rows.map((row, index) => `${index + 1}. ${row}`), "", batchCopy[locale].hint].join("\n");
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

export function webBatchCard(body: string) {
  const marker = /<!--waka-batch:([A-Za-z0-9_.-]+)-->\s*\n/.exec(body);
  if (!marker) return null;
  const card = batchRows(body.slice(marker.index + marker[0].length));
  return card && { ...card, id: marker[1]!, intro: body.slice(0, marker.index).trim() };
}
