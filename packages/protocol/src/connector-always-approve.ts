import type { Locale } from "./locale";

const labels = {
  en: "Always approve this tool", zh: "始终允许此工具",
  "pt-BR": "Sempre aprovar esta ferramenta", de: "Dieses Tool immer genehmigen",
};

export const alwaysOffer = {
  en: "With Always approve, this tool runs on this account when you ask, without a card. Automations can use it too.",
  zh: "始终允许后，你要求时，此工具会在这个账号上直接执行，不再询问。自动任务也能使用。",
  "pt-BR": "Com a aprovação automática, esta ferramenta roda nesta conta quando você pede, sem confirmação. Automações também podem usá-la.",
  de: "Mit „Immer genehmigen“ läuft dieses Tool auf diesem Konto ohne Rückfrage, wenn Sie darum bitten. Automatisierungen können es auch nutzen.",
};

/** The offers from before. Stored prompts still end in them. */
const EARLIER_OFFERS = {
  en: ["Always approve runs this tool automatically on this account, including automations.", "Always approve runs this tool automatically on this account, including scheduled tasks."],
  zh: ["始终允许后，此工具将在这个账号上自动运行，包括自动任务。", "始终允许后，此工具将在这个账号上自动运行，包括定时任务。"],
  "pt-BR": ["A aprovação automática vale para esta ferramenta nesta conta, inclusive em automações.", "A aprovação automática vale para esta ferramenta nesta conta, inclusive em tarefas agendadas."],
  de: ["Immer genehmigen gilt für dieses Tool auf diesem Konto, auch bei Automatisierungen.", "Immer genehmigen gilt für dieses Tool auf diesem Konto, auch bei geplanten Aufgaben."],
};

// The final line controls presentation only. Saving requires an eligible, live server pin.
export function offeredAlwaysApprove(prompt: string) {
  const last = prompt.split("\n").at(-1)!;
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    if (last === alwaysOffer[locale] || EARLIER_OFFERS[locale].includes(last)) return { label: labels[locale], locale };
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
