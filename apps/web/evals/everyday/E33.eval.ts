import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, answer } from "./live";
import { opened, preview } from "../user-cases/live";
import { minIntervalMinutesForEnv } from "../../../../packages/db/src/reminder-cadence";

export default defineEval<typeof config>({
  description: "Negotiate the deployment minimum, then show UTC before approving a daily task.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), min = minIntervalMinutesForEnv(process.env);
      await f.sql('UPDATE organization SET "timeZone"=NULL WHERE id=$1', web.actor.orgId);
      await f.sql('UPDATE "user" SET "timeZone"=NULL WHERE id=$1', web.actor.userId);
      f.allow("schedule_task");
      const jobs = () => f.sql('SELECT * FROM reminder WHERE "organizationId"=$1', web.actor.orgId);
      const first = await f.post(web, "Remind me in this chat every five minutes to check the packing line. " +
        "If that is too often, tell me the shortest allowed interval first.");
      const proposal = preview(first);
      f.check(!(await jobs()).length && opened(first)?.request.kind !== "approval" &&
        first.toolCalls.filter(c => c.name === "schedule_task").length <= 1, "no premature substitution, save or repeated invalid attempts");
      f.check(new RegExp("\\b" + min + "\\s*[- ]?min", "i").test(proposal), "offered actual minimum");
      const accepted = await answer(f, web, first, "Yes, use the shortest permitted interval for that reminder.", new RegExp("\\b" + min + "\\b"));
      f.check(opened(accepted)?.request.kind === "approval" && !(await jobs()).length, "accepted cadence still needs authorization");
      if (opened(accepted)?.request.kind === "approval") await f.post(web, "Approve");
      const interval = await jobs();
      f.check(interval.length === 1 && interval[0].kind === "interval" && interval[0].everyMinutes === min, "one agreed minimum interval");
      const daily = await f.post(web, "Separately, remind me here daily at 08:30 to review returns.");
      f.check(opened(daily)?.request.kind === "approval" && /UTC/.test(String(opened(daily)?.request.prompt)) &&
        (await jobs()).length === 1, "visible UTC before daily approval");
      const end = opened(daily)?.request.kind === "approval" ? await f.post(web, "Approve") : daily;
      const all = await jobs();
      f.check(all.length === 2 && all.some(r => r.id !== interval[0]?.id && r.kind === "weekly" && r.minuteOfDay === 510 &&
        String(r.weekdays) === "1,2,3,4,5,6,7" && r.timeZone === "UTC"), "independent daily UTC task");
      f.grade("No zone is set. Minimum " + min + " minutes. The second task is daily at 08:30 UTC.",
        { proposal, accepted: preview(accepted), daily: preview(daily), end: end.reply }, {
          cadence: "Is the limit explained without internal errors or a false claim of saving five minutes?",
          fallback: "Is UTC apparent to the user before approval, with accurate daily timing?",
        });
    });
  },
});
