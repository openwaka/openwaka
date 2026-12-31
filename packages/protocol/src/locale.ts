/** The languages Setall speaks. How a browser picks one is up to the web app (apps/web/lib/locale.ts). */
export const LOCALES = ["en", "zh", "pt-BR", "de"] as const;
export type Locale = (typeof LOCALES)[number];
