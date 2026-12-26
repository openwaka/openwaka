import type { Locale } from "./locale";

const labels = {
  en: "Always approve this tool", zh: "始终允许此工具",
  "pt-BR": "Sempre aprovar esta ferramenta", de: "Dieses Tool immer genehmigen",
};

export const alwaysOffer = {
  en: "Always approve runs this tool automatically on this account, including automations.",
  zh: "始终允许后，此工具将在这个账号上自动运行，包括自动任务。",
  "pt-BR": "A aprovação automática vale para esta ferramenta nesta conta, inclusive em automações.",
  de: "Immer genehmigen gilt für dieses Tool auf diesem Konto, auch bei Automatisierungen.",
};

/** The offers from when scheduled tasks had their own name. Stored prompts still end in them. */
const EARLIER_OFFERS = {
  en: "Always approve runs this tool automatically on this account, including scheduled tasks.",
  zh: "始终允许后，此工具将在这个账号上自动运行，包括定时任务。",
  "pt-BR": "A aprovação automática vale para esta ferramenta nesta conta, inclusive em tarefas agendadas.",
  de: "Immer genehmigen gilt für dieses Tool auf diesem Konto, auch bei geplanten Aufgaben.",
};

// The final line controls presentation only. Saving requires an eligible, live server pin.
export function offeredAlwaysApprove(prompt: string) {
  const last = prompt.split("\n").at(-1);
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    if (last === alwaysOffer[locale] || last === EARLIER_OFFERS[locale]) return { label: labels[locale], locale };
  }
  return null;
}

export function alwaysApproved(locale: Locale, actor?: string) {
  return {
    en: "Always approve enabled" + (actor ? " by " + actor : ""),
    zh: (actor ? actor + " " : "") + "已设为自动运行",
    "pt-BR": "Aprovação automática ativada" + (actor ? " por " + actor : ""),
    de: "Immer genehmigen aktiviert" + (actor ? " von " + actor : ""),
  }[locale];
}
