import { oomolProjectConfigFromEnv } from "@waka/connector-client";
import { defineSchedule } from "eve/schedules";

import { pollGoogleComments } from "../lib/google-comments";
import { reminderCron } from "../lib/reminder-cron";

/** Looks for new requests in comments, for members who turned it on. */
export default defineSchedule({
  cron: reminderCron(process.env),
  timezone: "UTC",
  async run({ to }) {
    if (oomolProjectConfigFromEnv(process.env)) await pollGoogleComments(to);
  },
});
