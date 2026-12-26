import { aisaCredits, aisaMicros, type CreditPricing } from "./aisa-price";

/** A budget as the form shows it: whole credits, rounded up, or US dollars to the micro without billing. */
export function formatBudgetInput(micros: number | null | undefined, pricing: CreditPricing = null): string {
  if (micros == null) return "";
  if (pricing) return aisaCredits(micros, "en", pricing, false).replace("<", "");
  // Format the integer micros directly, including amounts near Number.MAX_SAFE_INTEGER.
  const digits = String(micros).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "").padEnd(2, "0");
  return digits.slice(0, -6) + "." + fraction;
}

export function parseBudgetInput(raw: string, pricing: CreditPricing = null): { ok: true; micros: number | null } | { ok: false } {
  const value = raw.trim();
  if (!value) return { ok: true, micros: null };
  const match = (pricing ? /^(\d+)$/ : /^(\d+)(?:\.(\d{1,6}))?$/).exec(value);
  if (!match) return { ok: false };
  const micros = pricing ? aisaMicros(value, pricing) : Number(match[1] + (match[2] ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(micros) ? { ok: true, micros } : { ok: false };
}

/** What to save. Shown credits are rounded, so a budget that was not edited keeps its exact amount. */
export function editedBudget(raw: string, original: number | null | undefined, pricing: CreditPricing) {
  return raw === formatBudgetInput(original, pricing) ? { ok: true as const, micros: original ?? null } : parseBudgetInput(raw, pricing);
}
