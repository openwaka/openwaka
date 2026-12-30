import { spaced } from "./dates";
import { localeTag, type Locale } from "./locale";

const DAY = 24 * 60 * 60_000;

/** The calendar day in this time zone, such as 2026-12-24. */
export function dayKey(at: number | string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/** Calendar days from `from` to `to` in this time zone. Negative when `to` is earlier. */
export function daysBetween(from: number | string | Date, to: number | string | Date, timeZone: string): number {
  return Math.round((Date.parse(dayKey(to, timeZone)) - Date.parse(dayKey(from, timeZone))) / DAY);
}

export function clock(at: number | string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
}

export function dateLabel(at: number | string, timeZone: string, locale: Locale): string {
  return spaced(new Intl.DateTimeFormat(localeTag(locale), { timeZone, month: locale === "zh" ? "long" : "short", day: "numeric" }).format(new Date(at)), locale);
}

/** "today 16:00", "tomorrow 09:00", or the date with its time. */
export function soon(at: string, now: number, timeZone: string, locale: Locale): string {
  const days = daysBetween(now, at, timeZone);
  const day = days === 0 || days === 1
    ? new Intl.RelativeTimeFormat(localeTag(locale), { numeric: "auto" }).format(days, "day") : dateLabel(at, timeZone, locale);
  return `${day} ${clock(at, timeZone)}`;
}

/** How long something has waited, in its largest unit. */
export function waited(since: string, now: number, locale: Locale): string {
  const minutes = Math.max(1, Math.floor((now - Date.parse(since)) / 60_000));
  const [value, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 24 * 60 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / (24 * 60)), "day"];
  const text = new Intl.NumberFormat(localeTag(locale), { style: "unit", unit, unitDisplay: "long" }).format(value as number);
  return locale === "zh" ? text.replace(/(\d)(?=\D)/, "$1 ") : text;
}

/** How long ago something was, in its largest unit: "2 days ago". */
export function timeAgo(at: string, now: number, locale: Locale): string {
  const minutes = Math.max(1, Math.floor((now - Date.parse(at)) / 60_000));
  const [value, unit] = minutes < 60 ? [minutes, "minute"] as const : minutes < 24 * 60 ? [Math.floor(minutes / 60), "hour"] as const : [Math.floor(minutes / (24 * 60)), "day"] as const;
  const text = new Intl.RelativeTimeFormat(localeTag(locale), { numeric: "always" }).format(-value, unit);
  return locale === "zh" ? text.replace(/(\d)(?=\D)/, "$1 ") : text;
}

/** What stands between two messages: something at its time, or, without it, the date of what follows. */
export type Between<T> = { at: number; line?: T };

/**
 * What stands above each message, and at the end what follows the last: what the goal wrote down, at its time, and a date wherever
 * another day begins in this time zone. When all of it happened today there is no date. Messages keep their order, also when one has
 * an earlier time than the one before it.
 */
export function between<T extends { at: number }>(messages: readonly number[], lines: readonly T[], now: number, timeZone: string): Between<T>[][] {
  const left = [...lines].sort((a, b) => a.at - b.at);
  let last = 0, day = "", days = 0;
  const dated = (at: number): Between<T>[] => {
    const next = dayKey(at, timeZone);
    if (next === day) return [];
    day = next;
    days++;
    return [{ at }];
  };
  const slots = [...messages, Infinity].map((time) => {
    last = Math.max(last, time);
    const slot: Between<T>[] = [];
    while (left.length && left[0]!.at < last) {
      const line = left.shift()!;
      slot.push(...dated(line.at), { at: line.at, line });
    }
    return time === Infinity ? slot : [...slot, ...dated(last)];
  });
  return days === 1 && day === dayKey(now, timeZone) ? slots.map((slot) => slot.filter(({ line }) => line)) : slots;
}

const PLAIN = /[*_`~]+|^\s*(?:#+|[-*>•]|\d+\.)\s+|\[([^\]]+)\]\([^)]*\)/gm;
/** One line of markdown as plain text. */
export function plain(text: string): string {
  return text.replace(/<!--[^]*?-->/g, "").replace(PLAIN, "$1").replace(/\s+/g, " ").trim();
}

const LONG = 90;
/** What a text says first, as one plain line: a question with what comes before it when both fit, else alone. Anything else gives its first sentence. */
export function headline(text: string, locale: Locale): string {
  const [first = ""] = text.trim().split(/\n+/);
  const sentences = [...new Intl.Segmenter(localeTag(locale), { granularity: "sentence" }).segment(first)].map(({ segment }) => segment);
  const at = Math.max(0, sentences.findIndex(sentence => /[?？]["'”’）)]*\s*$/.test(sentence)));
  const from = plain(sentences.slice(0, at + 1).join("")).length > LONG ? at : 0;
  return plain(sentences.slice(from, at + 1).join("")).replace(/(?<![.。])[.。]$/, "");
}
