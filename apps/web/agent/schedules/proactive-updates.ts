import { defineSchedule } from "eve/schedules";
import { appendReply } from "../channels/web";
import { dispatchSystemRoutines } from "../lib/system-routines";

export default defineSchedule({
  cron: "*/15 * * * *",
  timezone: "UTC",
  async run() {
    await dispatchSystemRoutines(appendReply);
  },
});
