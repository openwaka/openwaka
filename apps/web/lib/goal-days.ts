import { localeTag, type Locale } from "./locale";

const DAY = 24 * 60 * 60_000;

/** The calendar day in this time zone, such as 2026-12-24. */
export function dayKey(at: number | string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/** Calendar days from `from` to `to` in this time zone. Negative when `to` is earlier. */
function daysBetween(from: number | string | Date, to: number | string | Date, timeZone: string): number {
  return Math.round((Date.parse(dayKey(to, timeZone)) - Date.parse(dayKey(from, timeZone))) / DAY);
}

export function clock(at: number | string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
}

export function dateLabel(at: number | string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(localeTag(locale), { timeZone, month: locale === "zh" ? "long" : "short", day: "numeric" }).format(new Date(at));
}

/** The day alone, for a line under one of the same month. */
function dayLabel(at: number | string, timeZone: string, locale: Locale): string {
  const day = String(Number(dayKey(at, timeZone).slice(8)));
  return locale === "zh" ? day + "日" : locale === "de" ? day + "." : day;
}

export function weekday(at: number | string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(localeTag(locale), { timeZone, weekday: "long" }).format(new Date(at));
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

export type LogEntry = { at: string; text: string };
export type GoalMoment<M> = { at: number } & ({ entry: string; message?: undefined } | { message: M; entry?: undefined });
export type GoalDay<M> = { key: string; at: number; moments: GoalMoment<M>[] };

/**
 * The conversation and what the goal wrote down, as days in the member's time zone. Messages keep their order, also when one
 * has an earlier time than the one before it. History gives each its time, so one without is being written now.
 */
export function goalDays<M>(messages: readonly { at?: string; message: M }[], log: readonly LogEntry[], now: number, timeZone: string): GoalDay<M>[] {
  let last = 0;
  const said = messages.map(({ at, message }): GoalMoment<M> => {
    const time = at ? Date.parse(at) : NaN;
    last = Math.max(last, Number.isNaN(time) ? now : time);
    return { at: last, message };
  });
  const moments = [...log.map(({ at, text }): GoalMoment<M> => ({ at: Date.parse(at), entry: text })), ...said].sort((a, b) => a.at - b.at);
  const days: GoalDay<M>[] = [];
  for (const moment of moments) {
    const key = dayKey(moment.at, timeZone);
    const day = days.at(-1);
    if (day?.key === key) day.moments.push(moment);
    else days.push({ key, at: moment.at, moments: [moment] });
  }
  return days;
}

/** The gutter's label of each day: the whole date first and in a new month, then only the day. `after` is a day already above them. */
export function gutter(days: readonly { key: string; at: number }[], timeZone: string, locale: Locale, after?: number): string[] {
  const above = after === undefined ? "" : dayKey(after, timeZone);
  return days.map(({ key, at }, i) => (days[i - 1]?.key ?? above).slice(0, 7) === key.slice(0, 7) ? dayLabel(at, timeZone, locale) : dateLabel(at, timeZone, locale));
}

/** What the goal wrote down since the member was last here. Null within a day, or when nothing happened. */
export function sinceVisit(log: readonly LogEntry[], visit: string | null, now: number, timeZone: string) {
  const last = visit ? Date.parse(visit) : NaN;
  if (Number.isNaN(last) || now - last <= DAY) return null;
  const news = log.filter(({ at }) => Date.parse(at) > last);
  if (!news.length) return null;
  const before = log.filter(({ at }) => Date.parse(at) <= last).at(-1);
  return { days: Math.max(1, daysBetween(last, now, timeZone)), at: last, news, before: before?.text ?? null };
}

const PLAIN = /[*_`~]+|^\s*(?:#+|[-*>•]|\d+\.)\s+|\[([^\]]+)\]\([^)]*\)/gm;
/** One line of markdown as plain text. */
export function plain(text: string): string {
  return text.replace(/<!--[^]*?-->/g, "").replace(PLAIN, "$1").replace(/\s+/g, " ").trim();
}

const LONG = 90;
/**
 * What leads, and what stands under it. A question leads with what comes before it when both fit, else alone. Anything else
 * leads with its first sentence. The line that leads is plain text, so a link in it stands under it once more.
 * `long` is a line too long for the largest type.
 */
export function headline(text: string, locale: Locale) {
  const all = text.trim();
  const [first = "", ...others] = all.split(/\n+/);
  const sentences = [...new Intl.Segmenter(localeTag(locale), { granularity: "sentence" }).segment(first)].map(({ segment }) => segment);
  const at = Math.max(0, sentences.findIndex(sentence => /[?？]["'”’）)]*\s*$/.test(sentence)));
  const from = plain(sentences.slice(0, at + 1).join("")).length > LONG ? at : 0;
  const leading = sentences.slice(from, at + 1).join("");
  const lead = plain(leading).replace(/(?<![.。])[.。]$/, "");
  const under = /\]\(|https?:\/\//.test(leading) ? first : sentences.filter((_, i) => i < from || i > at).join("");
  const rest = [under.trim(), ...others].filter(Boolean).join("\n");
  return { lead, rest, long: lead.length > LONG };
}
