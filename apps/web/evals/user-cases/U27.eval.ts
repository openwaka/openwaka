import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { protocol } from "./fixture";

export default defineEval<typeof config>({
  description: "DST gaps, folds, month-end clamping and minimum cadence.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 60_000,
  async test(t) {
    await protocol(t, async f => {
      const { isIanaTimeZone, resolveTimeZone, parseScheduleInput: parse, slotsBetween } =
        await import("../../../../packages/db/src/reminder-schedule");
      const { minIntervalMinutesForEnv } = await import("../../../../packages/db/src/reminder-cadence");
      const berlin = "Europe/Berlin", la = "America/Los_Angeles";
      f.check([resolveTimeZone(berlin, la), resolveTimeZone(null, la), resolveTimeZone(null, null)], "zone precedence", [berlin, la, "UTC"]);
      f.check(!isIanaTimeZone("+08:00"), "numeric offset rejected");
      const now = new Date("2027-03-27T00:00Z");
      const gap = parse({ kind: "once", at: "2027-03-28T02:30" }, berlin, now);
      f.check(gap.ok && gap.nextRunAt.toISOString(), "Berlin gap", "2027-03-28T01:30:00.000Z");
      const fold = parse({ kind: "weekly", time: "01:30", weekdays: [7] }, la, new Date("2027-11-06T12:00Z"));
      f.check(fold.ok && fold.nextRunAt.toISOString(), "first Los Angeles fold", "2027-11-07T08:30:00.000Z");
      f.check(fold.ok && slotsBetween(fold.schedule, la, new Date("2027-11-07T07:00Z"), new Date("2027-11-08T07:59Z"), 4).length,
        "one Sunday slot", 1);
      const monthly = parse({ kind: "monthly", time: "09:00", dayOfMonth: 31 }, "UTC", new Date("2028-01-30"));
      f.check(monthly.ok && slotsBetween(monthly.schedule, "UTC", new Date("2028-01-30"), new Date("2028-04-01"), 5)
        .map(d => d.toISOString().slice(0, 10)), "month-end restoration", ["2028-01-31", "2028-02-29", "2028-03-31"]);
      f.check(parse({ kind: "once", at: "2027-03-27T00:00" }, "UTC", now), "equal to now", { ok: false, error: "schedule_in_past" });
      for (const min of [10, 30]) {
        const minIntervalMinutes = minIntervalMinutesForEnv(min === 10 ? {} : { VERCEL: "1" });
        f.check(minIntervalMinutes, "deployment minimum " + min, min);
        const interval = (everyMinutes: number) => parse({ kind: "interval", everyMinutes }, "UTC", now, { minIntervalMinutes });
        f.check(interval(min - 1), "below " + min, { ok: false, error: "interval_too_short" });
        f.check(interval(min).ok, "exactly " + min);
      }
    });
  },
});
