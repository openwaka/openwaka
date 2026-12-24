import type { Locale } from "./locale";

function budgetLabel(locale: Locale, micros: number) {
  const amount = micros / 1_000_000;
  return { en: `Approve up to US$${amount}`, zh: `本话题 $${amount} 内放行`, "pt-BR": `Aprovar até US$${amount}`, de: `Bis US$${amount} freigeben` }[locale];
}

export function budgetOffer(locale: Locale, micros: number) {
  const prefix = { en: "Optional conversation budget (7 days)", zh: "可选话题预算（7 天）", "pt-BR": "Orçamento opcional da conversa (7 dias)", de: "Optionales Budget für die Unterhaltung (7 Tage)" };
  return `${prefix[locale]} · US$${micros / 1_000_000}`;
}

// Only an exact offer line can add a button. The response policy checks the actual amount against the server pin.
export function offeredBudget(prompt: string) {
  const line = prompt.split("\n").at(-1);
  const micros = Number(line?.match(/ · US\$([1-9]\d*)$/)?.[1]) * 1_000_000;
  if (!Number.isSafeInteger(micros)) return null;
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    if (line === budgetOffer(locale, micros)) return { locale, micros, label: budgetLabel(locale, micros) };
  }
  return null;
}
