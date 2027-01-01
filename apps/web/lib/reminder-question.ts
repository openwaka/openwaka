import type { Locale } from "./locale";

/** The same question while it is still a preview and when the server saves the answer. */
export const reminderQuestion: Record<Locale, string> = {
  en: "Want another reminder? Just tell me when.",
  zh: "要再提醒一次吗？告诉我时间就行。",
  "pt-BR": "Quer outro lembrete? É só me dizer quando.",
  de: "Noch einmal erinnern? Sag mir einfach, wann.",
};

export const reminderQuestionId = (answerId: string) => "reschedule:" + answerId;
