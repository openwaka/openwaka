import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  describeInstant,
  isHighFrequency,
  isIanaTimeZone,
  resolveTimeZone,
  nextSlotAfter,
  parseScheduleInput,
  runsMoreThanWeekly,
  runsPerDay,
  scheduleFromColumns,
  scheduleToColumns,
  slotsBetween,
  wallToInstant,
  weeklySlot,
  weeklySlots,
  type Schedule,
} from "./reminder-schedule.ts";

const SH = "Asia/Shanghai";
const NY = "America/New_York";
/** Convert Shanghai wall time to an instant. */
const sh = (y: number, m: number, d: number, h: number, mi: number) => wallToInstant({ year: y, month: m, day: d, hour: h, minute: mi }, SH);

describe("schedule input", () => {
  const now = sh(2026, 11, 4, 10, 0); // Wednesday

  it("accepts the four kinds and computes the first run strictly after now", () => {
    const once = parseScheduleInput({ kind: "once", at: "2026-11-09 10:00" }, SH, now);
    assert.ok(once.ok);
    assert.equal(once.nextRunAt.toISOString(), "2026-11-09T02:00:00.000Z");
    const workdays = parseScheduleInput({ kind: "weekly", time: "18:00", weekdays: [5, 1, 2, 3, 4, 4] }, SH, now);
    assert.ok(workdays.ok);
    assert.deepEqual(workdays.schedule, { kind: "weekly", minuteOfDay: 18 * 60, weekdays: [1, 2, 3, 4, 5] });
    assert.equal(workdays.nextRunAt.toISOString(), sh(2026, 11, 4, 18, 0).toISOString());
    const monthly = parseScheduleInput({ kind: "monthly", time: "09:00", dayOfMonth: 1 }, SH, now);
    assert.ok(monthly.ok);
    assert.equal(monthly.nextRunAt.toISOString(), sh(2026, 12, 1, 9, 0).toISOString());
    const interval = parseScheduleInput({ kind: "interval", everyMinutes: 10 }, SH, now);
    assert.ok(interval.ok);
    assert.equal(interval.nextRunAt.toISOString(), sh(2026, 11, 4, 10, 10).toISOString());
  });

  it("refuses intervals under the active minimum (10 default, 30 on Hobby), past one-shots and stray fields", () => {
    assert.deepEqual(parseScheduleInput({ kind: "interval", everyMinutes: 9 }, SH, now), { ok: false, error: "interval_too_short" });
    assert.deepEqual(parseScheduleInput({ kind: "interval", everyMinutes: 10 }, SH, now, { minIntervalMinutes: 30 }), { ok: false, error: "interval_too_short" });
    assert.deepEqual(parseScheduleInput({ kind: "interval", everyMinutes: 29 }, SH, now, { minIntervalMinutes: 30 }), { ok: false, error: "interval_too_short" });
    assert.equal(parseScheduleInput({ kind: "interval", everyMinutes: 30 }, SH, now, { minIntervalMinutes: 30 }).ok, true);
    assert.deepEqual(parseScheduleInput({ kind: "once", at: "2026-11-04 09:59" }, SH, now), { ok: false, error: "schedule_in_past" });
    assert.deepEqual(parseScheduleInput({ kind: "once", at: "tomorrow 9am" }, SH, now), { ok: false, error: "schedule_at_invalid" });
    assert.deepEqual(parseScheduleInput({ kind: "weekly", time: "25:00", weekdays: [1] }, SH, now), { ok: false, error: "schedule_time_invalid" });
    assert.deepEqual(parseScheduleInput({ kind: "weekly", time: "09:00", weekdays: [] }, SH, now), { ok: false, error: "schedule_weekdays_invalid" });
    assert.deepEqual(parseScheduleInput({ kind: "weekly", time: "09:00", weekdays: [0] }, SH, now), { ok: false, error: "schedule_weekdays_invalid" });
    assert.deepEqual(parseScheduleInput({ kind: "monthly", time: "09:00", dayOfMonth: 32 }, SH, now), { ok: false, error: "schedule_day_of_month_invalid" });
    assert.deepEqual(parseScheduleInput({ kind: "once", at: "2026-11-09 10:00", time: "09:00" }, SH, now), { ok: false, error: "schedule_field_unexpected" });
    assert.deepEqual(parseScheduleInput({ kind: "cron" }, SH, now), { ok: false, error: "schedule_kind_invalid" });
  });

  it("warns about cost only when a schedule runs more than six times a day", () => {
    const every = (everyMinutes: number): Schedule => ({ kind: "interval", everyMinutes, start: "2026-11-04T10:00" });
    assert.equal(runsPerDay(every(30)), 48);
    assert.equal(isHighFrequency(every(30)), true);
    assert.equal(isHighFrequency(every(239)), true);
    assert.equal(isHighFrequency(every(240)), false);
    assert.equal(isHighFrequency({ kind: "weekly", minuteOfDay: 540, weekdays: [1, 2, 3, 4, 5, 6, 7] }), false);
  });

  it("round-trips through the stored columns", () => {
    const schedules: Schedule[] = [
      { kind: "once", at: "2026-11-09T10:00" },
      { kind: "weekly", minuteOfDay: 545, weekdays: [1, 3, 5] },
      { kind: "monthly", minuteOfDay: 0, dayOfMonth: 31 },
      { kind: "interval", everyMinutes: 90, start: "2026-11-04T10:07" },
    ];
    for (const schedule of schedules) assert.deepEqual(scheduleFromColumns(scheduleToColumns(schedule)), schedule);
  });

  it("describes the task's local date and weekday across a UTC day boundary", () => {
    assert.equal(describeInstant(new Date("2026-12-04T01:30Z"), "America/Sao_Paulo"), "2026-12-03T22:30 Thu (America/Sao_Paulo)");
  });

  it("only accepts IANA names", () => {
    assert.equal(isIanaTimeZone("Asia/Shanghai"), true);
    assert.equal(isIanaTimeZone("America/Argentina/Buenos_Aires"), true);
    assert.equal(isIanaTimeZone("UTC"), true);
    assert.equal(isIanaTimeZone("+08:00"), false);
    assert.equal(isIanaTimeZone("Mars/Olympus"), false);
    assert.equal(isIanaTimeZone(""), false);
    assert.equal(isIanaTimeZone(null), false);
  });

  it("resolves the member's zone, then the team's, then UTC", () => {
    assert.equal(resolveTimeZone("Asia/Tokyo", "America/Sao_Paulo"), "Asia/Tokyo");
    assert.equal(resolveTimeZone(null, "America/Sao_Paulo"), "America/Sao_Paulo");
    assert.equal(resolveTimeZone("+08:00", "America/Sao_Paulo"), "America/Sao_Paulo");
    assert.equal(resolveTimeZone(undefined, null), "UTC");
    assert.equal(resolveTimeZone("", "Mars/Olympus"), "UTC");
  });
});

describe("schedule slots", () => {
  it("runs a monthly day-31 task on the last day of shorter months", () => {
    const schedule: Schedule = { kind: "monthly", minuteOfDay: 9 * 60, dayOfMonth: 31 };
    const feb = nextSlotAfter(schedule, SH, sh(2027, 2, 1, 0, 0));
    assert.equal(feb?.toISOString(), sh(2027, 2, 28, 9, 0).toISOString());
    const mar = nextSlotAfter(schedule, SH, feb!);
    assert.equal(mar?.toISOString(), sh(2027, 3, 31, 9, 0).toISOString());
  });

  it("keeps the wall clock across daylight saving time", () => {
    const daily: Schedule = { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7] };
    // New York leaves DST on 2026-11-01. Local 09:00 is 13:00Z the day before and 14:00Z the day after.
    const before = nextSlotAfter(daily, NY, new Date("2026-10-31T00:00:00Z"));
    assert.equal(before?.toISOString(), "2026-10-31T13:00:00.000Z");
    const afterSwitch = nextSlotAfter(daily, NY, new Date("2026-11-01T12:00:00Z"));
    assert.equal(afterSwitch?.toISOString(), "2026-11-01T14:00:00.000Z");
    // A nonexistent 02:30 during spring-forward lands after the clock change.
    const gap = wallToInstant({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, NY);
    assert.equal(gap.toISOString(), "2027-03-14T07:30:00.000Z");
  });

  it("resolves skipped and repeated local times the same way in every zone", () => {
    const at = (zone: string, y: number, m: number, d: number, h: number, mi: number) =>
      wallToInstant({ year: y, month: m, day: d, hour: h, minute: mi }, zone).toISOString();
    // Use the pre-transition offset for a nonexistent local time: 02:30 becomes 03:30 under the new offset.
    assert.equal(at("Europe/Berlin", 2026, 3, 29, 2, 30), "2026-03-29T01:30:00.000Z"); // 03:30 CEST
    assert.equal(at("Australia/Sydney", 2026, 10, 4, 2, 30), "2026-10-03T16:30:00.000Z"); // 03:30 AEDT
    assert.equal(at(NY, 2026, 3, 8, 2, 30), "2026-03-08T07:30:00.000Z"); // 03:30 EDT
    // Use the first occurrence of a repeated local time, still under the daylight-saving offset.
    assert.equal(at("Europe/Berlin", 2026, 10, 25, 2, 30), "2026-10-25T00:30:00.000Z"); // 02:30 CEST
    assert.equal(at("Australia/Sydney", 2026, 4, 5, 2, 30), "2026-04-04T15:30:00.000Z"); // 02:30 AEDT
    assert.equal(at(NY, 2026, 11, 1, 1, 30), "2026-11-01T05:30:00.000Z"); // 01:30 EDT
    // Ordinary times and zones without DST are unaffected.
    assert.equal(at("Europe/Berlin", 2026, 3, 29, 1, 59), "2026-03-29T00:59:00.000Z");
    assert.equal(at("Europe/Berlin", 2026, 3, 29, 3, 0), "2026-03-29T01:00:00.000Z");
    assert.equal(at("Europe/Berlin", 2026, 10, 25, 3, 0), "2026-10-25T02:00:00.000Z");
    assert.equal(at("Australia/Sydney", 2026, 10, 4, 3, 0), "2026-10-03T16:00:00.000Z");
    assert.equal(at(SH, 2026, 3, 29, 2, 30), "2026-03-28T18:30:00.000Z");
    assert.equal(at(SH, 2026, 10, 25, 2, 30), "2026-10-24T18:30:00.000Z");
    assert.equal(at("UTC", 2026, 3, 29, 2, 30), "2026-03-29T02:30:00.000Z");
  });

  it("lists the slots between two instants, latest last, at most the latest N", () => {
    const workdays: Schedule = { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5] };
    // Friday 09:00 through the following Tuesday 10:00 includes Friday, Monday and Tuesday.
    const slots = slotsBetween(workdays, SH, sh(2026, 11, 6, 9, 0), sh(2026, 11, 10, 10, 0), 10);
    assert.deepEqual(slots.map((slot) => slot.toISOString()), [
      sh(2026, 11, 6, 9, 0).toISOString(),
      sh(2026, 11, 9, 9, 0).toISOString(),
      sh(2026, 11, 10, 9, 0).toISOString(),
    ]);
    assert.equal(slotsBetween(workdays, SH, sh(2026, 11, 6, 9, 0), sh(2026, 11, 10, 10, 0), 2).length, 2);
    const interval: Schedule = { kind: "interval", everyMinutes: 30, start: "2026-11-04T10:00" };
    const half = slotsBetween(interval, SH, sh(2026, 11, 4, 10, 30), sh(2026, 11, 4, 12, 10), 50);
    assert.deepEqual(half.map((slot) => slot.toISOString()), [
      sh(2026, 11, 4, 10, 30).toISOString(),
      sh(2026, 11, 4, 11, 0).toISOString(),
      sh(2026, 11, 4, 11, 30).toISOString(),
      sh(2026, 11, 4, 12, 0).toISOString(),
    ]);
    const once: Schedule = { kind: "once", at: "2026-11-04T10:00" };
    assert.deepEqual(slotsBetween(once, SH, sh(2026, 11, 4, 10, 0), sh(2026, 11, 4, 11, 0), 5).map((slot) => slot.toISOString()), [
      sh(2026, 11, 4, 10, 0).toISOString(),
    ]);
    assert.equal(nextSlotAfter(once, SH, sh(2026, 11, 4, 10, 0)), null);
  });
});

describe("the weekly pace", () => {
  const daily: Schedule = { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7] };
  const iso = (slot: Date | null) => slot?.toISOString();

  it("runs at the first original slot a week after the last run", () => {
    const pace = { from: sh(2026, 11, 10, 9, 0), lastRunAt: sh(2026, 11, 9, 9, 0) };
    assert.equal(iso(weeklySlot(daily, SH, sh(2026, 11, 9, 9, 0), pace)), iso(sh(2026, 11, 9, 9, 0)), "before the pace starts");
    assert.equal(iso(weeklySlot(daily, SH, sh(2026, 11, 10, 9, 0), pace)), iso(sh(2026, 11, 16, 9, 0)));
    assert.equal(iso(weeklySlot(daily, SH, sh(2026, 11, 16, 9, 0), pace)), iso(sh(2026, 11, 16, 9, 0)));
    // A week after a Friday run that failed on Monday is the next Friday.
    const workdays: Schedule = { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5] };
    assert.equal(iso(weeklySlot(workdays, SH, sh(2026, 11, 16, 9, 0), { ...pace, lastRunAt: sh(2026, 11, 6, 9, 0) })), iso(sh(2026, 11, 16, 9, 0)));
    assert.equal(iso(weeklySlot(daily, SH, sh(2026, 11, 10, 9, 0), { ...pace, lastRunAt: null })), iso(sh(2026, 11, 10, 9, 0)), "a task without a run waits for none");
  });

  it("keeps the local time across a clock change in either direction", () => {
    const at = (month: number, day: number) => wallToInstant({ year: 2026, month, day, hour: 9, minute: 0 }, NY);
    for (const [last, next] of [[at(3, 4), at(3, 11)], [at(10, 28), at(11, 4)]] as const) {
      const pace = { from: last, lastRunAt: last };
      assert.equal(iso(weeklySlot(daily, NY, new Date(last.getTime() + 1), pace)), iso(next));
    }
    // An interval counts real time.
    const hourly: Schedule = { kind: "interval", everyMinutes: 60, start: "2026-03-01T00:30" };
    const last = nextSlotAfter(hourly, NY, at(3, 4))!;
    assert.equal(weeklySlot(hourly, NY, new Date(last.getTime() + 1), { from: last, lastRunAt: last })!.getTime() - last.getTime(), 7 * 86_400_000);
  });

  it("lists the slots a task will really run at", () => {
    const list = weeklySlots(daily, SH, sh(2026, 11, 8, 9, 0), sh(2026, 11, 30, 9, 0), sh(2026, 11, 10, 9, 0));
    assert.deepEqual(list.map(iso), [8, 9, 16, 23, 30].map(day => iso(sh(2026, 11, day, 9, 0))));
  });

  it("concerns only schedules with more than one slot a week", () => {
    const interval = (days: number): Schedule => ({ kind: "interval", everyMinutes: days * 1440, start: "2026-11-01T09:00" });
    assert.deepEqual([daily, { ...daily, weekdays: [1, 4] }, interval(1 / 24), interval(3.5)].map(schedule => runsMoreThanWeekly(schedule as Schedule)), [true, true, true, true]);
    assert.deepEqual([{ ...daily, weekdays: [1] }, interval(4), interval(7), { kind: "monthly", minuteOfDay: 540, dayOfMonth: 1 }, { kind: "once", at: "2026-11-04T10:00" }]
      .map(schedule => runsMoreThanWeekly(schedule as Schedule)), [false, false, false, false, false]);
  });
});
