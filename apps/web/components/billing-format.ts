"use client";

import { useMemo } from "react";

import { billingCopy } from "@/lib/billing-copy";
import { fill } from "@/lib/fill";
import { creditsToMicros, moneyFormatter, roughly, type Runway } from "@/lib/billing-model";
import { formatCredits } from "@/lib/credits";
import { dayText } from "@/lib/dates";
import { useLocale } from "@/lib/i18n";
import { listText, type Locale } from "@/lib/locale";

/** Copy and number, money and date formats for the Billing page in the current language. */
export function useBillingFormat(currency: string, creditUsd: string) {
  const { locale } = useLocale();
  return useMemo(() => billingFormat(locale, currency, creditUsd), [locale, currency, creditUsd]);
}

export function billingFormat(locale: Locale, currency: string, creditUsd: string) {
  // "14:05" in every language, as in the artboard.
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const number = new Intl.NumberFormat(locale);
  const microsPerCredit = Number(creditsToMicros(1, creditUsd));
  return {
    locale,
    creditUsd,
    copy: billingCopy(locale),
    fill,
    money: moneyFormatter(locale, currency),
    /** Available credits round down; `<1` for a positive amount below one credit. */
    credits: (micros: string | number) => formatCredits(String(micros), locale, creditUsd),
    /** Credits as a plain number, for arithmetic such as shares and the daily pace. */
    creditCount: (micros: string | number) => Number(micros) / microsPerCredit,
    number: (value: number) => number.format(value),
    /** "Nov 28"; with the year outside this one. */
    day: (value: string | number | Date) => dayText(value, locale),
    time: (value: string | number | Date) => time.format(new Date(value)),
    list: (items: string[]) => listText(items, locale),
    /** Sentences of one paragraph: Chinese runs them together, the others separate them with a space. */
    sentences: (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(locale === "zh" ? "" : " "),
  };
}

export type BillingFormat = ReturnType<typeof billingFormat>;

/** The runway line under the credit bar; null for no line. `threshold`: the Pix reminder's threshold in micro-USD. */
export function runwayText(runway: Runway, format: BillingFormat, threshold?: string): string | null {
  const { copy, fill } = format;
  // Under one credit a day there is no pace worth projecting from.
  if (runway.kind === "none" || (runway.kind !== "paused" && format.creditCount(runway.daily) < 1)) return null;
  if (runway.kind === "paused") {
    return {
      member: copy.restartMember, free: copy.restartFree, topUpLimit: copy.restartTopUpLimit, topUp: copy.restartTopUp,
      limit: copy.restartLimit, plan: copy.restartPlan,
    }[runway.restart];
  }
  const pace = fill(copy.pace, { daily: format.number(roughly(format.creditCount(runway.daily))) });
  if (runway.kind === "pastRenewal") return pace + fill(copy.lastPast, { date: format.day(runway.renewal) });
  if (runway.then === "free") return pace + fill(copy.runOutFree, { date: format.day(runway.date) });
  const then = runway.then === "reminder" && threshold ? fill(copy.afterReminder, { threshold: format.credits(threshold) })
    : runway.then === "auto" ? copy.afterAuto : runway.then === "pause" ? copy.afterPause : "";
  return pace + fill(copy.runOut, { date: format.day(runway.date) }) + then;
}

/** Stripe's card brand ("visa") as shown ("Visa"). */
export function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
