import { readCreditUsd, readStarterStages, STARTER_STAGES, type StarterStage } from "@waka/db/credits";
import type { PricingCopy } from "@/components/landing/pricing-copy";
import { wholeCredits } from "@/lib/credits";
import { localeTag, type Locale } from "@/lib/locale";

type StarterOfferValues = { freeCredits: string; freeUsd: string; freeSteps: string };

const USD: Record<Locale, (amount: string) => string> = {
  en: (amount) => `$${amount}`,
  zh: (amount) => `${amount} 美元`,
  "pt-BR": (amount) => `US$ ${amount}`,
  de: (amount) => `${amount} $`,
};

/**
 * The starter offer as the pricing page states it, from the settings Billing grants by: each stage's amount
 * (STARTER_STAGE_CONFIG in @waka/db/credits) converted with `WAKA_CREDIT_USD`. `{freeSteps}` lists the stages that
 * have an amount, in order, from `steps`; a stage set to `0` is left out. The page is prerendered, so a changed
 * setting shows after the next deployment.
 */
export function starterOfferValues(
  steps: Record<StarterStage, string>,
  locale: Locale,
  env: Record<string, string | undefined> = process.env,
): StarterOfferValues {
  const amounts = readStarterStages(env);
  const creditUsd = readCreditUsd(env);
  const tag = localeTag(locale);
  const credits = (micros: bigint) => new Intl.NumberFormat(tag).format(wholeCredits(micros, creditUsd));
  const total = STARTER_STAGES.reduce((sum, stage) => sum + amounts[stage], BigInt(0));
  const listed = STARTER_STAGES.filter((stage) => amounts[stage] > BigInt(0));
  const cents = total % BigInt(1_000_000) !== BigInt(0);
  return {
    freeCredits: credits(total),
    freeUsd: USD[locale](new Intl.NumberFormat(tag, { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 }).format(Number(total) / 1_000_000)),
    freeSteps: new Intl.ListFormat(tag, { type: "conjunction" }).format(
      listed.map((stage) => steps[stage].replaceAll("{credits}", credits(amounts[stage]))),
    ),
  };
}

/** The Pricing copy with `{freeCredits}`, `{freeUsd}` and `{freeSteps}` filled; the page fills its other placeholders. */
export function fillStarterOffer(
  pricing: PricingCopy,
  locale: Locale,
  env: Record<string, string | undefined> = process.env,
): PricingCopy {
  const values = starterOfferValues(pricing.plans.free.steps, locale, env);
  const fill = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value.replace(/\{(freeCredits|freeUsd|freeSteps)\}/g, (_, key: keyof StarterOfferValues) => values[key]);
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]));
    return value;
  };
  return fill(pricing) as PricingCopy;
}
