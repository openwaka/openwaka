import { dateLabel, daysBetween } from "./goal-days";
import { localeTag, type Locale } from "./locale";

/** After a pause this long the conversation says when it went on. */
const PAUSE_MS = 60 * 60_000;

export function timeLabel(at: string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(localeTag(locale), { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(at));
}

/** "Today", "Yesterday" or the date. */
function dayLabel(at: string, now: number, timeZone: string, locale: Locale): string {
  const days = daysBetween(at, now, timeZone), tag = localeTag(locale);
  const day = days === 0 || days === 1 ? new Intl.RelativeTimeFormat(tag, { numeric: "auto" }).format(-days, "day")
    : days < 300 ? dateLabel(at, timeZone, locale)
    : new Intl.DateTimeFormat(tag, { timeZone, dateStyle: "medium" }).format(new Date(at));
  return day.charAt(0).toLocaleUpperCase(tag) + day.slice(1);
}

/** "Today 9:41 AM", "Yesterday 4:05 PM", or the date with its time. */
export const momentLabel = (at: string, now: number, timeZone: string, locale: Locale) => `${dayLabel(at, now, timeZone, locale)} ${timeLabel(at, timeZone, locale)}`;

/** Where there is little room: today's time, "Yesterday" or the date. */
export const shortMoment = (at: string, now: number, timeZone: string, locale: Locale) =>
  daysBetween(at, now, timeZone) === 0 ? timeLabel(at, timeZone, locale) : dayLabel(at, now, timeZone, locale);

/**
 * Before which messages the conversation says the time: the first one after a pause or on a new day. A conversation that began
 * today needs none on top. `times` has when each message was written, and nothing where that is not known.
 */
export function pauses(times: readonly (string | undefined)[], now: number, timeZone: string): boolean[] {
  let last: string | undefined;
  return times.map((at) => {
    if (!at) return false;
    const before = last;
    last = at;
    return daysBetween(before ?? now, at, timeZone) !== 0 || (!!before && Date.parse(at) - Date.parse(before) >= PAUSE_MS);
  });
}
