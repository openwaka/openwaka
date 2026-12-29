import type { Locale } from "../locale";

/** Reais with up to two decimals and no separators, so "1.500" and "1,50" are refused instead of guessed. */
export const BRL_AMOUNT = /^\d{1,9}(?:\.\d{1,2})?$/;

/** The most one charge may ask for until an admin sets another amount: R$ 5,000.00. */
export const DEFAULT_MAX_CENTS = 500_000;

/** Exact cents of a decimal string, or null when it is not a positive BRL amount. */
export function parseBrl(value: string): number | null {
  if (!BRL_AMOUNT.test(value)) return null;
  const [reais, cents = ""] = value.split(".");
  const total = Number(reais) * 100 + Number(cents.padEnd(2, "0"));
  return total > 0 ? total : null;
}

/** A typed amount with a decimal point or comma, as the decimal string above. A thousands separator is refused, not guessed. */
export function brlInput(value: string): string | null {
  const text = value.trim().replace(/^R\$\s*/i, "").replace(",", ".");
  return parseBrl(text) === null ? null : text;
}

/** "1234.50". With at most 11 digits, the number read from it goes into JSON as exactly this amount. */
export const brlDecimal = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
export const brlNumber = (cents: number) => Number(brlDecimal(cents));

/** Cents of an amount that Asaas sent as a JSON number, or null when it has a fraction of a cent. */
export function brlCents(value: number): number | null {
  const cents = Math.round(value * 100);
  return Number.isSafeInteger(cents) && cents >= 0 && brlNumber(cents) === value ? cents : null;
}

export function formatBrl(cents: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : locale, { style: "currency", currency: "BRL" }).format(brlNumber(cents));
}
