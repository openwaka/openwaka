import { defineSchedule } from "eve/schedules";

import { refineSkills } from "../lib/skill-refining";

export default defineSchedule({
  cron: "0 * * * *",
  timezone: "UTC",
  run: refineSkills,
});
