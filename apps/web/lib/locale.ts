import { LOCALES, type Locale } from "@waka/protocol/locale";

export { LOCALES, type Locale };
export const LANGUAGE_NAMES: Record<Locale, string> = { en: "English", zh: "Simplified Chinese", "pt-BR": "Brazilian Portuguese", de: "German" };
export const LOCALE_LABELS: Record<Locale, string> = { en: "English", zh: "简体中文", "pt-BR": "Português (Brasil)", de: "Deutsch" };
export const LOCALE_MENU_LABELS: Record<Locale, string> = { en: "Language", zh: "语言", "pt-BR": "Idioma", de: "Sprache" };
export function localeTag(locale: Locale): string { return locale === "zh" ? "zh-CN" : locale; }
/** A day without its year, such as "1 Jan". */
export function shortDay(date: Date, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : localeTag(locale), { day: "numeric", month: "short", timeZone }).format(date);
}
/** How often something repeats, in its largest whole unit: "10 minutes", "1 hour", "7 days". */
export function intervalText(minutes: number, locale: Locale): string {
  const [value, unit] = minutes % 1440 === 0 ? [minutes / 1440, "day"] : minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return new Intl.NumberFormat(localeTag(locale), { style: "unit", unit, unitDisplay: "long" }).format(value);
}
/** "A, B or C". Chinese has a space between a Latin name and the word before the last one, as everywhere in the copy. */
export function listText(items: readonly string[], locale: Locale, type: "conjunction" | "disjunction" = "conjunction"): string {
  const text = new Intl.ListFormat(localeTag(locale), { type }).format(items);
  return locale === "zh" ? text.replace(/(?<=[\w)])([和或])(?=[\w(])/g, " $1 ") : text;
}
export function htmlLanguage(locale: Locale): string { return locale === "zh" ? "zh-Hans" : locale; }

export const LOCALE_COOKIE_KEY = "waka_locale";

/** Browser language preference saved alongside the cookie on a manual switch. */
export const LOCALE_STORAGE_KEY = "waka_locale_preference";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** First supported language in Accept-Language order, or null if none match. */
export function acceptLanguageLocale(acceptLanguage: string | null | undefined): Locale | null {
  const ranked = (acceptLanguage ?? "")
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().toLowerCase().split(";");
      const q = params.find((p) => p.trim().startsWith("q="));
      return { tag, q: q ? Number(q.trim().slice(2)) || 0 : 1 };
    })
    .filter((entry) => entry.tag && entry.q > 0)
    .sort((a, b) => b.q - a.q);

  for (const { tag } of ranked) {
    if (tag === "zh" || tag.startsWith("zh-")) return "zh";
    if (tag === "en" || tag.startsWith("en-")) return "en";
    if (tag === "pt" || tag.startsWith("pt-")) return "pt-BR";
    if (tag === "de" || tag.startsWith("de-")) return "de";
  }
  return null;
}

/**
 * Prefer the user's language cookie, then Accept-Language, then English.
 * Server rendering and proxy.ts share this pure function without passing a request object.
 */
export function pickLocale(saved: string | undefined, acceptLanguage: string | null | undefined): Locale {
  return isLocale(saved) ? saved : (acceptLanguageLocale(acceptLanguage) ?? "en");
}

/**
 * Read the requesting page's language from waka_locale, then Accept-Language.
 * Unlike pickLocale, return null if neither resolves so callers can try another source, such as the account
 * locale.
 */
export function requestLocale(headers: Headers | null | undefined): Locale | null {
  if (!headers) return null;
  const saved = headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE_KEY}=([^;]*)`))?.[1];
  return isLocale(saved) ? saved : acceptLanguageLocale(headers.get("accept-language"));
}

/** Use the first supported email language, falling back to English. */
export function emailLocale(...candidates: unknown[]): Locale {
  return candidates.find(isLocale) ?? "en";
}
