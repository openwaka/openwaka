import { defineSchedule } from "eve/schedules";

import { runProactiveTick } from "../lib/proactive-runner";
import { reminderCron } from "../lib/reminder-cron";

/** Heartbeat and Workflow Discovery. Each team's own times are in `proactive_routine_state`. */
export default defineSchedule({
  cron: reminderCron(process.env),
  timezone: "UTC",
  async run() {
    await runProactiveTick();
  },
});
