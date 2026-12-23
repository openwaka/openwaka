import { defineSchedule } from "eve/schedules";

import { pollAisaAsyncJobs } from "../lib/aisa-async-poll";

// Every minute: a job's final cost can arrive long after the turn that submitted it stopped reading it.
export default defineSchedule({
  cron: "* * * * *",
  timezone: "UTC",
  async run() {
    const result = await pollAisaAsyncJobs();
    if (result.settled > 0 || result.expired > 0) console.info("Settled asynchronous AIsa jobs", result);
  },
});
