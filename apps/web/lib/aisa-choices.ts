import { aisaMicros, aisaPrice, creditPricing, type CreditPricing } from "./aisa-price";
import { LOCALES, type Locale } from "./locale";

const prefix: Record<Locale, string> = { en: "Optional conversation budget (7 days)", zh: "可选话题预算（7 天）", "pt-BR": "Orçamento opcional da conversa (7 dias)", de: "Optionales Budget für die Unterhaltung (7 Tage)" };

/** Budgets are whole US dollars, so without billing they are written without cents. */
const amountOf = (locale: Locale, micros: number, pricing: CreditPricing) => pricing ? aisaPrice(micros, locale, pricing) : `US$${micros / 1_000_000}`;

export function budgetLabel(locale: Locale, micros: number, pricing = creditPricing()) {
  const amount = amountOf(locale, micros, pricing);
  return { en: `Approve up to ${amount}`, zh: `本话题 ${pricing ? amount : amount.slice(2) + " "}内放行`, "pt-BR": `Aprovar até ${amount}`, de: `Bis ${amount} freigeben` }[locale];
}

/** WhatsApp shows at most 20 characters on a button, and the amount must never be cut off. */
function shortBudgetLabel(locale: Locale, micros: number, pricing: CreditPricing) {
  const amount = amountOf(locale, micros, pricing);
  const label = { en: `Up to ${amount}`, zh: `${amount}内放行`, "pt-BR": `Até ${amount}`, de: `Bis ${amount}` }[locale];
  return [budgetLabel(locale, micros, pricing), label].find(text => text.length <= 20) ?? "≤ " + amount.split(" ")[0]!;
}

export function budgetOffer(locale: Locale, micros: number, pricing = creditPricing()) {
  return `${prefix[locale]} · ${amountOf(locale, micros, pricing)}`;
}

/** The whole-dollar budget that an offer line stands for. It is found by writing the line again, never by rounding back. */
function offeredMicros(line: string, locale: Locale, pricing: CreditPricing) {
  const digits = line.slice(line.lastIndexOf(" · ")).replace(/\D/g, "");
  if (!digits) return null;
  const near = pricing ? Math.floor(aisaMicros(digits, pricing) / 1_000_000) : Number(digits);
  return [near, near + 1].map(dollars => dollars * 1_000_000)
    .find(micros => micros > 0 && Number.isSafeInteger(micros) && line === budgetOffer(locale, micros, pricing)) ?? null;
}

// Only an exact offer line can add a button. The response policy checks the actual amount against the server pin.
// A card from before billing showed credits still says US$, and its button does too.
export function offeredBudget(prompt: string, current = creditPricing()) {
  const line = prompt.split("\n").at(-1)!;
  const locale = LOCALES.find(locale => line.startsWith(prefix[locale] + " · "));
  if (!locale) return null;
  for (const pricing of current ? [current, null] : [null]) {
    const micros = offeredMicros(line, locale, pricing);
    if (micros) return { locale, micros, label: budgetLabel(locale, micros, pricing), shortLabel: shortBudgetLabel(locale, micros, pricing) };
  }
  return null;
}
