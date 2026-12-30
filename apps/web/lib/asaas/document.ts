export type PayerDocument = { kind: "cpf" | "cnpj"; value: string };

/** Modulo 11 over the characters before a check digit. A letter in a CNPJ counts as its ASCII code minus 48. */
function checkDigit(text: string, maxWeight: number) {
  let weight = 2;
  let sum = 0;
  for (const char of [...text].reverse()) {
    sum += (char.charCodeAt(0) - 48) * weight;
    weight = weight === maxWeight ? 2 : weight + 1;
  }
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

/** A CPF or CNPJ with valid check digits, without punctuation. CNPJs can hold letters since July 2026. */
export function parseDocument(input: string): PayerDocument | null {
  const value = input.replace(/[\s./-]/g, "").toUpperCase();
  const kind = /^\d{11}$/.test(value) ? "cpf" : /^[0-9A-Z]{12}\d{2}$/.test(value) ? "cnpj" : null;
  if (!kind || /^(.)\1+$/.test(value)) return null;
  const body = value.slice(0, -2);
  const maxWeight = kind === "cpf" ? 11 : 9;
  const first = checkDigit(body, maxWeight);
  return value.endsWith(`${first}${checkDigit(body + first, maxWeight)}`) ? { kind, value } : null;
}

/** Enough to tell two payers apart, not enough to use the number. */
export function maskDocument(input: string | null | undefined): string | null {
  const value = input?.replace(/[\s./-]/g, "") ?? "";
  if (value.length === 11) return `CPF ***.***.${value.slice(6, 9)}-${value.slice(9)}`;
  if (value.length === 14) return `CNPJ **.***.***/${value.slice(8, 12)}-${value.slice(12)}`;
  return value ? "***" : null;
}

/** Takes tax numbers and Pix codes out of text that leaves the app. Other long numbers, such as IDs and times, stay readable. */
export const redactPayerData = (text: string) => text
  .replace(/\b000201\d{2}[^"\\\n]{10,600}?6304[0-9A-F]{4}\b/gi, "[pix code]")
  .replace(/(?<![\w.-])(?:\d{3}\.\d{3}\.\d{3}-\d{2}|[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}-\d{2})(?![\w-])/gi, "[tax number]")
  .replace(/(?<![\w.-])(?:\d{11}|\d{14})(?![\w-])/g, number => parseDocument(number) ? "[tax number]" : number);

/** Hides anything shaped like a CPF, CNPJ or phone number in text that Asaas wrote. */
export const maskNumbers = (text: string) => text.replace(/\d(?:[\s./-]?\d){9,}/g, "***");
