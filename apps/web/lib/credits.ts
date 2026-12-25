import { decimalRatio, MICROS_PER_USD, roundRatio } from "@waka/db/credits";

type CreditFormat = { markup?: string; grouping?: boolean; rounding?: "floor" | "nearest" | "ceil" };

function creditRatio(micros: string | number | bigint, creditUsd: string, markup?: string) {
  const credit = decimalRatio(creditUsd);
  const cost = markup ? decimalRatio(markup) : { numerator: BigInt(1), denominator: BigInt(1) };
  return {
    numerator: BigInt(micros) * credit.denominator * cost.numerator,
    denominator: credit.numerator * MICROS_PER_USD * cost.denominator,
  };
}

export function wholeCredits(micros: bigint, creditUsd: string): number {
  const { numerator, denominator } = creditRatio(micros, creditUsd);
  return Number(numerator / denominator);
}

export function formatCredits(
  micros: string | number | bigint, locale: string, creditUsd: string, { markup, grouping = true, rounding = "floor" }: CreditFormat = {},
): string {
  const { numerator, denominator } = creditRatio(micros, creditUsd, markup);
  if (numerator > BigInt(0) && numerator < denominator) return "<1";
  const credits = rounding === "nearest" ? roundRatio(numerator, denominator)
    : rounding === "ceil" ? (numerator + denominator - BigInt(1)) / denominator
      : numerator / denominator;
  return new Intl.NumberFormat(locale, { useGrouping: grouping }).format(credits);
}

/** Preserve the exact stored money when an input's displayed value is unchanged. */
export function creditInputMicros(input: string, original: string, micros: string, creditUsd: string): string | null {
  if (input === original) return micros;
  if (!/^\d+$/.test(input)) return null;
  const credit = decimalRatio(creditUsd);
  return roundRatio(BigInt(input) * credit.numerator * MICROS_PER_USD, credit.denominator).toString();
}

export function creditUsagePercent(balanceMicros: string | bigint, periodMicros: string | bigint): number {
  const balance = BigInt(balanceMicros);
  const period = BigInt(periodMicros);
  if (period <= BigInt(0) || balance >= period) return 0;
  if (balance <= BigInt(0)) return 100;
  return Number((period - balance) * BigInt(10_000) / period) / 100;
}
