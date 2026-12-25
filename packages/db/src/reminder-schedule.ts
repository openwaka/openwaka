/**
 * Scheduled task recurrence rules interpret wall times in the task's IANA zone, captured at creation. The web
 * form, agent tool and scheduler share these database-free functions.
 * - once: run once at a local date and time.
 * - weekly: run at the same time on selected ISO weekdays (1 = Monday, 7 = Sunday). Select all seven for daily, or
 * 1-5 for weekdays.
 * - monthly: run at the same time on the selected day, clamping missing dates (such as the 31st in April or
 * February 30) to the last day of the month.
 * - interval: run every N minutes from a local start time, with N ≥ 10 (30 on Vercel Hobby's 15-minute cron).
 * Across zones, use the pre-transition offset for nonexistent local times: Berlin's 02:30 on the last Sunday in
 * March runs at 03:30 CEST. For repeated times, use the first occurrence.
 */

export type ScheduleKind = "once" | "weekly" | "monthly" | "interval";

/** Local date and time without a zone, in YYYY-MM-DDTHH:MM format. */
export type LocalDateTime = string;

export type Schedule =
  | { kind: "once"; at: LocalDateTime }
  | { kind: "weekly"; minuteOfDay: number; weekdays: number[] }
  | { kind: "monthly"; minuteOfDay: number; dayOfMonth: number }
  | { kind: "interval"; everyMinutes: number; start: LocalDateTime };

/** The zone used when neither the member nor the team has one. */
export const DEFAULT_TIME_ZONE = "UTC";
/** Hard minimum interval in minutes on minute-cadence deployments. */
export const MIN_INTERVAL_MINUTES = 10;
/** Show a cost notice above this many runs per day. Each run is a full model turn. */
const HIGH_FREQUENCY_RUNS_PER_DAY = 6;
/** Maximum scheduling horizon for a one-off task. */
const ONCE_MAX_AHEAD_MS = 5 * 366 * 86_400_000;
const INTERVAL_MAX_MINUTES = 31 * 24 * 60;

// ---- Time zones ----

/** Accept Intl-supported IANA names such as Area/Location or UTC and reject numeric offsets such as +08:00. */
export function isIanaTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  if (!/^(?:[A-Za-z][A-Za-z0-9_+-]*)(?:\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A member's effective time zone: their own (user.timeZone), else the team's (organization.timeZone), else UTC. */
export function resolveTimeZone(member: unknown, team: unknown): string {
  if (isIanaTimeZone(member)) return member;
  return isIanaTimeZone(team) ? team : DEFAULT_TIME_ZONE;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    formatters.set(timeZone, found);
  }
  return found;
}

const WEEKDAY_INDEX: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export type WallClock = { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number };

/** Wall time for this instant in timeZone. weekday uses ISO numbering (1 = Monday). */
export function wallClock(instant: Date, timeZone: string): WallClock {
  const parts = formatter(timeZone).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: Number(read("year")),
    month: Number(read("month")),
    day: Number(read("day")),
    hour: Number(read("hour")) % 24,
    minute: Number(read("minute")),
    second: Number(read("second")),
    weekday: WEEKDAY_INDEX[read("weekday")] ?? 1,
  };
}

/** Offset from UTC in milliseconds for timeZone at this instant. */
function offsetMs(instant: Date, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * Convert wall time to an instant using candidate offsets from the previous and next days (at most one transition
 * per day).
 * Pick the earliest candidate that converts back to the given wall time, resolving repeated times to their first
 * occurrence.
 * If neither matches, use the previous day's offset to cross the spring-forward gap, e.g. 02:30 becomes 03:30.
 */
export function wallToInstant(
  wall: { year: number; month: number; day: number; hour: number; minute: number },
  timeZone: string,
): Date {
  const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const before = offsetMs(new Date(guess - 86_400_000), timeZone);
  const after = offsetMs(new Date(guess + 86_400_000), timeZone);
  const matching = [guess - before, guess - after].filter((instant) => offsetMs(new Date(instant), timeZone) === guess - instant);
  return new Date(matching.length > 0 ? Math.min(...matching) : guess - before);
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/;

export function parseLocalDateTime(value: unknown): { year: number; month: number; day: number; hour: number; minute: number } | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(LOCAL);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59) return null;
  return { year, month, day, hour, minute };
}

function formatLocalDateTime(wall: { year: number; month: number; day: number; hour: number; minute: number }): LocalDateTime {
  return `${wall.year}-${pad(wall.month)}-${pad(wall.day)}T${pad(wall.hour)}:${pad(wall.minute)}`;
}

export function localNow(now: Date, timeZone: string): LocalDateTime {
  return formatLocalDateTime(wallClock(now, timeZone));
}

/** Represent an absolute minute as a one-off wall time. Use UTC for the later
 * occurrence when the preferred zone maps the same wall time to the earlier occurrence. */
export function onceAtInZone(instant: Date, preferredZone: string): { at: string; timeZone: string } {
  const wall = wallClock(instant, preferredZone);
  if (wallToInstant(wall, preferredZone).getTime() === Math.floor(instant.getTime() / 60_000) * 60_000) {
    return { at: formatLocalDateTime(wall), timeZone: preferredZone };
  }
  return { at: localNow(instant, "UTC"), timeZone: "UTC" };
}

/** Convert HH:MM to minutes since midnight. */
function parseClock(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

export function formatClock(minuteOfDay: number): string {
  return `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Add or subtract days in the Gregorian calendar, independently of time zones. */
function addDays(day: { year: number; month: number; day: number }, delta: number) {
  const utc = new Date(Date.UTC(day.year, day.month - 1, day.day) + delta * 86_400_000);
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
    weekday: ((utc.getUTCDay() + 6) % 7) + 1,
  };
}

// ---- Scheduled slots ----

/** First instant on the schedule in timeZone strictly later than the after argument, or null if none remains. */
export function nextSlotAfter(schedule: Schedule, timeZone: string, after: Date): Date | null {
  const afterMs = after.getTime();
  if (schedule.kind === "once") {
    const wall = parseLocalDateTime(schedule.at);
    if (!wall) return null;
    const at = wallToInstant(wall, timeZone);
    return at.getTime() > afterMs ? at : null;
  }
  if (schedule.kind === "interval") {
    const wall = parseLocalDateTime(schedule.start);
    if (!wall || schedule.everyMinutes <= 0) return null;
    const start = wallToInstant(wall, timeZone).getTime();
    const step = schedule.everyMinutes * 60_000;
    if (start > afterMs) return new Date(start);
    const k = Math.floor((afterMs - start) / step) + 1;
    return new Date(start + k * step);
  }
  const today = wallClock(after, timeZone);
  if (schedule.kind === "weekly") {
    if (schedule.weekdays.length === 0) return null;
    // Look ahead eight days to cover the seven-day cycle even if today's slot has passed.
    for (let forward = 0; forward <= 8; forward += 1) {
      const day = addDays(today, forward);
      if (!schedule.weekdays.includes(day.weekday)) continue;
      const slot = daySlot(day, schedule.minuteOfDay, timeZone);
      if (slot.getTime() > afterMs) return slot;
    }
    return null;
  }
  for (let forward = 0; forward <= 2; forward += 1) {
    const month0 = today.month - 1 + forward;
    const year = today.year + Math.floor(month0 / 12);
    const month = (month0 % 12) + 1;
    const day = Math.min(schedule.dayOfMonth, daysInMonth(year, month));
    const slot = daySlot({ year, month, day }, schedule.minuteOfDay, timeZone);
    if (slot.getTime() > afterMs) return slot;
  }
  return null;
}

/**
 * Return the most recent limit slots in [from, to], ordered earliest first.
 * The scheduler uses these to record slots missed during downtime and find the latest due slot.
 */
export function slotsBetween(schedule: Schedule, timeZone: string, from: Date, to: Date, limit: number): Date[] {
  if (to.getTime() < from.getTime() || limit <= 0) return [];
  if (schedule.kind === "interval") {
    const wall = parseLocalDateTime(schedule.start);
    if (!wall || schedule.everyMinutes <= 0) return [];
    const start = wallToInstant(wall, timeZone).getTime();
    const step = schedule.everyMinutes * 60_000;
    if (start > to.getTime()) return [];
    const last = start + Math.floor((to.getTime() - start) / step) * step;
    const out: Date[] = [];
    for (let at = last; at >= Math.max(start, from.getTime()) && out.length < limit; at -= step) out.push(new Date(at));
    return out.reverse();
  }
  const out: Date[] = [];
  let cursor = new Date(from.getTime() - 1);
  // Walk forward and keep the last limit slots. This branch runs at most daily, so months of downtime take only a few hundred steps.
  for (let guard = 0; guard < 5000; guard += 1) {
    const next = nextSlotAfter(schedule, timeZone, cursor);
    if (!next || next.getTime() > to.getTime()) break;
    out.push(next);
    if (out.length > limit) out.shift();
    cursor = next;
  }
  return out;
}

const WEEK_MS = 7 * 86_400_000;
/** More than any clock change, which makes a week of the same local time an hour shorter or longer. */
const CLOCK_CHANGE_MS = 2 * 3_600_000;

/** A recurring task that nobody reacted to runs once a week from `from` on. `lastRunAt` is the slot of its last run that did not fail. */
export type WeeklyPace = { from: Date; lastRunAt: Date | null };

/** The first slot, from this original one on, that a task at a weekly pace runs at. The slots before it are passed over. */
export function weeklySlot(schedule: Schedule, timeZone: string, slot: Date, { from, lastRunAt }: WeeklyPace): Date | null {
  if (slot < from || !lastRunAt) return slot;
  // Intervals count real time, so a clock change does not move them.
  const due = lastRunAt.getTime() + WEEK_MS - (schedule.kind === "interval" ? 0 : CLOCK_CHANGE_MS);
  return slot.getTime() >= due ? slot : nextSlotAfter(schedule, timeZone, new Date(due - 1));
}

/** The slots up to `to` that a task runs at, from its next run on, when it runs once a week from `from` on and no run fails. */
export function weeklySlots(schedule: Schedule, timeZone: string, next: Date, to: Date, from: Date): Date[] {
  const slots: Date[] = [];
  for (let slot: Date | null = next; slot && slot <= to;) {
    slots.push(slot);
    const after = nextSlotAfter(schedule, timeZone, slot);
    slot = after && weeklySlot(schedule, timeZone, after, { from, lastRunAt: slot });
  }
  return slots;
}

/** Whether a schedule has more than one slot a week, so that running once a week would be less. */
export function runsMoreThanWeekly(schedule: Schedule): boolean {
  return schedule.kind === "weekly" ? schedule.weekdays.length > 1 : schedule.kind === "interval" && schedule.everyMinutes * 60_000 * 2 <= WEEK_MS;
}

function daySlot(day: { year: number; month: number; day: number }, minuteOfDay: number, timeZone: string): Date {
  return wallToInstant({ ...day, hour: Math.floor(minuteOfDay / 60), minute: minuteOfDay % 60 }, timeZone);
}

/** Maximum daily runs. Round 1440 / N up for intervals (239 minutes can yield seven runs on some days). Other schedules run at most once a day. */
export function runsPerDay(schedule: Schedule): number {
  if (schedule.kind === "interval") return Math.ceil((24 * 60) / schedule.everyMinutes);
  return 1;
}

export function isHighFrequency(schedule: Schedule): boolean {
  return runsPerDay(schedule) > HIGH_FREQUENCY_RUNS_PER_DAY;
}

// ---- Input ----

/** Input shared by the web form and task creation tool. Accept fields for the selected kind and reject extras. */
export type ScheduleInput = {
  kind?: unknown;
  /** once takes a local date and time. For interval, the optional first run defaults to one interval from now. */
  at?: unknown;
  /** weekly and monthly use local time in HH:MM format. */
  time?: unknown;
  /** weekly uses ISO weekdays from 1 (Monday) to 7 (Sunday). */
  weekdays?: unknown;
  /** monthly uses a day of the month from 1 through 31. */
  dayOfMonth?: unknown;
  /** interval uses a period of at least 10 minutes (30 on Vercel Hobby's 15-minute cadence). */
  everyMinutes?: unknown;
};

export type ScheduleError =
  | "schedule_kind_invalid"
  | "schedule_at_invalid"
  | "schedule_in_past"
  | "schedule_too_far"
  | "schedule_time_invalid"
  | "schedule_weekdays_invalid"
  | "schedule_day_of_month_invalid"
  | "schedule_interval_invalid"
  | "interval_too_short"
  | "schedule_field_unexpected";

export type ParsedSchedule = { ok: true; schedule: Schedule; nextRunAt: Date } | { ok: false; error: ScheduleError };

export type ScheduleValidationOptions = {
  /** Override the minimum interval floor (must be at least MIN_INTERVAL_MINUTES). */
  minIntervalMinutes?: number;
};

/**
 * Validate and normalize the schedule and compute its first run strictly after now.
 * Reject past one-off tasks and schedules with no next run so the database holds only runnable tasks.
 */
export function parseScheduleInput(
  input: ScheduleInput,
  timeZone: string,
  now: Date,
  options?: ScheduleValidationOptions,
): ParsedSchedule {
  const shaped = scheduleFromInput(input, timeZone, now, options);
  if (!shaped.ok) return shaped;
  const schedule = shaped.schedule;
  if (schedule.kind === "once") {
    const at = wallToInstant(parseLocalDateTime(schedule.at)!, timeZone);
    if (at.getTime() <= now.getTime()) return { ok: false, error: "schedule_in_past" };
    if (at.getTime() - now.getTime() > ONCE_MAX_AHEAD_MS) return { ok: false, error: "schedule_too_far" };
  }
  const nextRunAt = nextSlotAfter(schedule, timeZone, now);
  if (!nextRunAt) return { ok: false, error: "schedule_in_past" };
  return { ok: true, schedule, nextRunAt };
}

/**
 * Convert input to a schedule based on shape alone, allowing past times. An interval without at starts one
 * interval after now.
 * The web calendar uses this to derive weekly slots from the API's schedule, including past weeks.
 */
export function scheduleFromInput(
  input: ScheduleInput,
  timeZone: string,
  now: Date,
  options?: ScheduleValidationOptions,
): { ok: true; schedule: Schedule } | { ok: false; error: ScheduleError } {
  const kind = input.kind;
  const present = (key: keyof ScheduleInput) => input[key] !== undefined && input[key] !== null && input[key] !== "";
  const only = (...keys: Array<keyof ScheduleInput>) =>
    (["at", "time", "weekdays", "dayOfMonth", "everyMinutes"] as const).every((key) => keys.includes(key) || !present(key));
  let schedule: Schedule;
  if (kind === "once") {
    if (!only("at")) return { ok: false, error: "schedule_field_unexpected" };
    const wall = parseLocalDateTime(input.at);
    if (!wall) return { ok: false, error: "schedule_at_invalid" };
    schedule = { kind, at: formatLocalDateTime(wall) };
  } else if (kind === "weekly") {
    if (!only("time", "weekdays")) return { ok: false, error: "schedule_field_unexpected" };
    const minuteOfDay = parseClock(input.time);
    if (minuteOfDay === null) return { ok: false, error: "schedule_time_invalid" };
    const weekdays = normalizeWeekdays(input.weekdays);
    if (!weekdays) return { ok: false, error: "schedule_weekdays_invalid" };
    schedule = { kind, minuteOfDay, weekdays };
  } else if (kind === "monthly") {
    if (!only("time", "dayOfMonth")) return { ok: false, error: "schedule_field_unexpected" };
    const minuteOfDay = parseClock(input.time);
    if (minuteOfDay === null) return { ok: false, error: "schedule_time_invalid" };
    const day = Number(input.dayOfMonth);
    if (!Number.isInteger(day) || day < 1 || day > 31) return { ok: false, error: "schedule_day_of_month_invalid" };
    schedule = { kind, minuteOfDay, dayOfMonth: day };
  } else if (kind === "interval") {
    if (!only("everyMinutes", "at")) return { ok: false, error: "schedule_field_unexpected" };
    const every = Number(input.everyMinutes);
    if (!Number.isInteger(every) || every <= 0 || every > INTERVAL_MAX_MINUTES) return { ok: false, error: "schedule_interval_invalid" };
    const minInterval = Math.max(MIN_INTERVAL_MINUTES, options?.minIntervalMinutes ?? MIN_INTERVAL_MINUTES);
    if (every < minInterval) return { ok: false, error: "interval_too_short" };
    let start: LocalDateTime;
    if (present("at")) {
      const wall = parseLocalDateTime(input.at);
      if (!wall) return { ok: false, error: "schedule_at_invalid" };
      start = formatLocalDateTime(wall);
    } else {
      start = localNow(new Date(now.getTime() + every * 60_000), timeZone);
    }
    schedule = { kind, everyMinutes: every, start };
  } else {
    return { ok: false, error: "schedule_kind_invalid" };
  }
  return { ok: true, schedule };
}

function normalizeWeekdays(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const days = new Set<number>();
  for (const item of value) {
    const day = Number(item);
    if (!Number.isInteger(day) || day < 1 || day > 7) return null;
    days.add(day);
  }
  return [...days].sort((a, b) => a - b);
}

// ---- Storage columns and schedules ----

/** Schedule columns on the reminder table. localStart is a timestamp without time zone, read as a UTC Date. */
export type ScheduleColumns = {
  kind: string;
  localStart: Date | null;
  minuteOfDay: number | null;
  weekdays: number[] | null;
  dayOfMonth: number | null;
  everyMinutes: number | null;
};

export function scheduleToColumns(schedule: Schedule): ScheduleColumns {
  const none = { localStart: null, minuteOfDay: null, weekdays: [] as number[], dayOfMonth: null, everyMinutes: null };
  if (schedule.kind === "once") return { ...none, kind: "once", localStart: localToColumn(schedule.at) };
  if (schedule.kind === "weekly") return { ...none, kind: "weekly", minuteOfDay: schedule.minuteOfDay, weekdays: [...schedule.weekdays] };
  if (schedule.kind === "monthly") return { ...none, kind: "monthly", minuteOfDay: schedule.minuteOfDay, dayOfMonth: schedule.dayOfMonth };
  return { ...none, kind: "interval", everyMinutes: schedule.everyMinutes, localStart: localToColumn(schedule.start) };
}

/** Reconstruct a schedule from stored columns. Return null on inconsistent values so the scheduler skips the row. The CHECK constraint normally prevents this. */
export function scheduleFromColumns(row: ScheduleColumns): Schedule | null {
  if (row.kind === "once" && row.localStart) return { kind: "once", at: columnToLocal(row.localStart) };
  if (row.kind === "weekly" && row.minuteOfDay !== null && row.weekdays && row.weekdays.length > 0) {
    return { kind: "weekly", minuteOfDay: row.minuteOfDay, weekdays: [...row.weekdays].sort((a, b) => a - b) };
  }
  if (row.kind === "monthly" && row.minuteOfDay !== null && row.dayOfMonth !== null) {
    return { kind: "monthly", minuteOfDay: row.minuteOfDay, dayOfMonth: row.dayOfMonth };
  }
  if (row.kind === "interval" && row.localStart && row.everyMinutes) {
    return { kind: "interval", everyMinutes: row.everyMinutes, start: columnToLocal(row.localStart) };
  }
  return null;
}

function localToColumn(local: LocalDateTime): Date {
  const wall = parseLocalDateTime(local)!;
  return new Date(Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute));
}

function columnToLocal(value: Date): LocalDateTime {
  return formatLocalDateTime({
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
    hour: value.getUTCHours(),
    minute: value.getUTCMinutes(),
  });
}

/** Shape used by the form and API responses. It matches ScheduleInput and can be sent back unchanged on edit. */
export function scheduleToInput(schedule: Schedule): {
  kind: ScheduleKind;
  at?: string;
  time?: string;
  weekdays?: number[];
  dayOfMonth?: number;
  everyMinutes?: number;
} {
  if (schedule.kind === "once") return { kind: "once", at: schedule.at };
  if (schedule.kind === "weekly") return { kind: "weekly", time: formatClock(schedule.minuteOfDay), weekdays: schedule.weekdays };
  if (schedule.kind === "monthly") return { kind: "monthly", time: formatClock(schedule.minuteOfDay), dayOfMonth: schedule.dayOfMonth };
  return { kind: "interval", everyMinutes: schedule.everyMinutes, at: schedule.start };
}

/** A model-facing timestamp in the task's local zone. */
export function describeInstant(instant: Date, timeZone: string): string {
  const weekday = new Intl.DateTimeFormat("en", { weekday: "short", timeZone }).format(instant);
  return `${localNow(instant, timeZone)} ${weekday} (${timeZone})`;
}
