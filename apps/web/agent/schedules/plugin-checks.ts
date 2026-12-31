import { defineSchedule } from "eve/schedules";

import { runPluginChecks } from "../lib/plugin-checks";

export default defineSchedule({
  cron: "17 * * * *",
  timezone: "UTC",
  run: runPluginChecks,
});
