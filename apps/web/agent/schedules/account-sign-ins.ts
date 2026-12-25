import { defineSchedule } from "eve/schedules";

import { reminderCron } from "../lib/reminder-cron";
import { pollSignIns } from "../lib/team-account-connect";

// The sign-in page never calls Waka back, so the admins hear about an account even when the person who connected it says nothing.
export default defineSchedule({
  cron: reminderCron(process.env),
  timezone: "UTC",
  async run() {
    await pollSignIns();
  },
});
