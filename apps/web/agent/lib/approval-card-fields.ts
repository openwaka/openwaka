import type { Locale } from "../../lib/locale";
import { record } from "./tool-support";

/** One input of a call as the approval card lists it. A list keeps its items, and an empty value stays visible. */
export type CardField = { key: string; value: unknown };

const empty: Record<Locale, string> = { en: "empty (cleared)", zh: "空（清空）", "pt-BR": "vazio (limpo)", de: "leer (wird geleert)" };

function fileData(length: number, locale: Locale) {
  if (locale === "zh") return `文件数据（${length} 个字符）`;
  if (locale === "pt-BR") return `dados do arquivo (${length} caracteres)`;
  if (locale === "de") return `Dateidaten (${length} Zeichen)`;
  return `file data (${length} characters)`;
}

/** Every input under an object, with nested objects walked into dotted names. */
export function cardFields(object: Record<string, unknown>, prefix = ""): CardField[] {
  return Object.entries(object).flatMap(([key, value]) => {
    if (value === undefined) return [];
    const nested = record(value);
    return nested && Object.keys(nested).length ? cardFields(nested, `${prefix}${key}.`) : [{ key: prefix + key, value }];
  });
}

/** A list with objects or lists in it, which needs numbers and brackets to stay readable. */
function nestedList(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.some((item) => item !== null && typeof item === "object");
}

/** A value in full. Quotes keep a text apart from the fields around it when it has their punctuation. */
export function cardValue(value: unknown, locale: Locale, key = ""): string {
  if (typeof value === "string") {
    const text = value.replace(/\s+/g, " ").trim();
    if (!text) return empty[locale];
    // Encoded file contents are not something a person can review.
    if (/Base64$/.test(key)) return fileData(text.length, locale);
    return /[;,()"]| \/ /.test(text) ? `"${text}"` : text;
  }
  if (Array.isArray(value)) {
    if (!value.length) return empty[locale];
    return nestedList(value)
      ? value.map((item, index) => `${index + 1} (${cardValue(item, locale)})`).join(", ")
      : value.map((item) => cardValue(item, locale)).join(" / ");
  }
  const object = record(value);
  if (!object) return value === null || value === undefined ? empty[locale] : String(value);
  const fields = Object.entries(object).filter(([, item]) => item !== undefined);
  if (!fields.length) return empty[locale];
  return fields.map(([name, item]) => {
    const text = cardValue(item, locale, name);
    return `${name} ${nestedList(item) || Object.keys(record(item) ?? {}).length ? `(${text})` : text}`;
  }).join(", ");
}

/** The fields as card lines: short ones together, and each list of objects on its own line. */
export function cardFieldLines(fields: CardField[], label: string, locale: Locale, show: (value: string) => string): string[] {
  const colon = locale === "zh" ? "：" : ": ";
  const text = ({ key, value }: CardField) => show(cardValue(value, locale, key));
  const short = fields.filter((field) => !nestedList(field.value));
  return [
    ...(short.length ? [`${label}${colon}${short.map((field) => `${show(field.key)} ${text(field)}`).join("; ")}`] : []),
    ...fields.filter((field) => nestedList(field.value)).map((field) => `${label} (${show(field.key)})${colon}${text(field)}`),
  ];
}
