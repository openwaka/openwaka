import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { api } from "../everyday/fixture";
import { companion } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Exact micro-dollar budgets and one-off instants survive form edits and duplication.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { formatBudgetInput, parseBudgetInput } = await import("../../lib/reminder-budget");
      const { duplicateOnceAt, mapApiReminderToDemo } = await import("../../lib/api/reminder-view-model");
      const { createReminderForOrg } = companion<typeof import("../../lib/api/reminders-api")>("./lib/api/reminders-api.ts");
      const { reminderFormSubmissionMeta } = companion<typeof import("../../components/reminder-form-dialog")>("./components/reminder-form-dialog.tsx");
      const actor = await f.member(), web = await f.web(actor);
      const body = { title: "Budget", instruction: "Check rates", platform: "web", visibility: "org",
        schedule: { kind: "weekly", weekdays: [1], time: "09:00" }, aisaBudgetMicros: 2500 };
      const created = await (await api(web, "reminders", "POST", body)).json();
      const reminderId = created.reminder.id;
      for (const [value, expected] of [["0.0025", 2500], ["0.000125", 125], ["0.00", 0], ["", null]] as const) {
        const parsed = parseBudgetInput(value);
        f.check(parsed.ok && parsed.micros === expected && formatBudgetInput(expected) === value, "budget form " + expected);
        const patch = expected === 2500 ? { title: "New title" } : { aisaBudgetMicros: parsed.ok && parsed.micros };
        const response = await api(web, "reminders/[reminderId]", "PATCH", patch, { reminderId });
        const stored = (await f.sql('SELECT title,"aisaBudgetMicros" FROM reminder WHERE id=$1', reminderId))[0];
        f.check(response.ok && (await response.json()).reminder.aisaBudgetMicros === expected && stored.title === "New title" &&
          (stored.aisaBudgetMicros === null ? null : Number(stored.aisaBudgetMicros)) === expected, "persist budget " + expected);
      }
      const now = new Date("2026-10-31T00:00:00Z"), zone = "America/New_York", at = "2026-11-01T06:30";
      const caller = { organizationId: actor.orgId, userId: actor.userId };
      const source = await createReminderForOrg(caller, { ...body, schedule: { kind: "once", at: at + "Z" } }, now);
      if (!source.ok) throw new Error(source.error);
      const item = mapApiReminderToDemo(source.reminder);
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', zone, actor.userId);
      const copy = duplicateOnceAt(item.schedule!.at!, item.timeZone, zone, now);
      f.check(copy, "ambiguous second hour falls back to UTC", { at, timeZone: "UTC" });
      const meta = reminderFormSubmissionMeta({ kind: "duplicate", item });
      const result = await createReminderForOrg(caller, { ...body, ...meta, entryPoint: "duplicate",
        schedule: { kind: "once", at: copy.at + (copy.timeZone === "UTC" ? "Z" : "") } }, now);
      f.check(result.ok && result.reminder.visibility === "personal" && result.reminder.contextMode === "task", "personal task copy");
      f.check(result.ok && result.reminder.nextRunAt === "2026-11-01T06:30:00.000Z", "second repeated hour preserved");
      if (result.ok) await f.sql("UPDATE reminder SET status='cancelled' WHERE id=ANY($1)", [[item.id, result.reminder.id]].flat());
    });
  },
});
