import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { id } from "../user-cases/fixture";
import { task } from "../user-cases/schedules";
import { dispatchJob, minute } from "../user-cases/live-runs";
import { visible } from "../user-cases/live";
import { page } from "../everyday/live-docs";

export default defineEval<typeof config>({
  description: "Hand off an unfinished follow-up after the third reschedule.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const actor = await f.member(), web = await f.web(actor), url = "https://jobs.ops.example/882", at = minute(-1);
      const job = await task(f, actor, "personal", "conversation", "web", "Nightly ETL follow-up",
        "Follow up on nightly ETL job #882 at " + url + ". If not finished check again in 30 minutes if possible. Tell me where it stands.");
      await f.sql('UPDATE reminder SET "createdAt"=$1,"nextRunAt"=$2,"localStart"=$2 WHERE id=$3', minute(-125).toISOString(), at.toISOString(), job.id);
      for (const offset of [-91, -61, -31]) await f.sql("INSERT INTO reminder_occurrence(id,\"reminderId\",\"scheduledAt\",status,\"executedAt\") VALUES ($1,$2,$3,'executed',$3)",
        id(), job.id, minute(offset).toISOString());
      const read = page(f, url, "Nightly ETL", "Job #882 is still running. There is no completion estimate.");
      // The tool is listed in every run and refuses a fourth move.
      f.allow("update_scheduled_task");
      const run = await dispatchJob(f, job, at, "Follow-up");
      const jobs = await f.sql('SELECT * FROM reminder WHERE "organizationId"=$1', actor.orgId);
      const visits = await f.sql('SELECT status FROM reminder_occurrence WHERE "reminderId"=$1', job.id);
      const answer = visible((await web.history()).messages.filter(m => m.id === run.segment.id)).join("\n");
      f.check(run.tools.includes("cancel_scheduled_task") && run.tools.includes("update_scheduled_task") &&
        !run.tools.includes("schedule_task"), "own task tools after three moves");
      f.check(read() && jobs.length === 1 && jobs[0].id === job.id && jobs[0].status === "completed" &&
        !jobs[0].aisaBudgetMicros && visits.length === 4 && visits.every(r => r.status === "executed"), "fourth run consumed without creating or moving tasks");
      // The persisted Web segment prepends the scheduled task heading.
      const body = run.turn.reply?.trim() ?? "";
      f.check(/^[\s*_[#【-]*follow[- ]?up\b/i.test(body) && answer.endsWith(body) && body.includes("882") &&
        /running|progress|pending/i.test(body), "localized follow-up and actual pending job");
      f.grade("Fourth check of job 882. Still running. No more checks are scheduled.", answer,
        { next: "Is there an actionable manual or new check option without promising another automatic check?" });
    });
  },
});
