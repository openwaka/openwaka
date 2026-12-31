import { localeTag, type Locale } from "./locale";

type When = { /** The viewer's time zone. Without one, the browser's. */ timeZone?: string; now?: number };

/** Chinese dates have a space on both sides of a number, as everywhere in the copy. */
export const spaced = (text: string, locale: Locale) => locale === "zh" ? text.replace(/(\d+)([年月日])/g, "$1 $2 ").replace(/ {2,}/g, " ").trim() : text;

function format(at: number | string | Date, locale: Locale, { timeZone, now = Date.now() }: When, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const year = (value: number | Date) => new Intl.DateTimeFormat("en", { timeZone, year: "numeric" }).format(value);
  return spaced(new Intl.DateTimeFormat(localeTag(locale), {
    timeZone, month: locale === "zh" ? "long" : "short", day: "numeric", ...(year(date) === year(now) ? {} : { year: "numeric" }), ...options,
  }).format(date), locale);
}

/** A day as every page of the console writes it: "Dec 30", with the year only when it is not this one. */
export function dayText(at: number | string | Date, locale: Locale, when: When = {}): string {
  return format(at, locale, when, {});
}

/** A day of the week: "Wed, Dec 30". */
export function weekdayText(at: number | string | Date, locale: Locale, when: When = {}): string {
  return format(at, locale, when, { weekday: "short" });
}

/** A moment: "Dec 30, 23:02". */
export function momentText(at: number | string | Date, locale: Locale, when: When = {}): string {
  return format(at, locale, when, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}
