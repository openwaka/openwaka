import { billingEnabled, markedUpMicros, readCreditMarkup, readCreditUsd } from "@waka/db/credits";

import { formatCredits } from "./credits";
import { localeTag, type Locale } from "./locale";

/** What one credit is worth and what is charged on top of an AIsa price. Null without billing, where there are no credits. */
type CreditPricing = { creditUsd: string; markup: string } | null;

export function creditPricing(): CreditPricing {
  return billingEnabled() ? { creditUsd: readCreditUsd(), markup: readCreditMarkup() } : null;
}

const units: Record<Locale, [one: string, many: string]> = {
  en: ["credit", "credits"], zh: ["积分", "积分"], "pt-BR": ["crédito", "créditos"], de: ["Credit", "Credits"],
};

/** The number of credits for an AIsa price, rounded up, so it never says less than the price can cost. */
function aisaCredits(micros: number, locale: Locale, pricing: NonNullable<CreditPricing>, grouping = true) {
  return formatCredits(markedUpMicros(micros, pricing.markup), localeTag(locale), pricing.creditUsd, { rounding: "ceil", grouping });
}

/** An AIsa price as people read it: what the team pays in credits, or US$ without billing. */
export function aisaPrice(micros: number, locale: Locale, pricing = creditPricing()): string {
  if (!pricing) {
    const [dollars, cents = ""] = (micros / 1_000_000).toFixed(6).replace(/0+$/, "").split(".");
    return `US$${dollars}.${cents.padEnd(2, "0")}`;
  }
  const credits = aisaCredits(micros, locale, pricing);
  return credits + " " + units[locale][credits === "1" || credits === "<1" ? 0 : 1];
}
