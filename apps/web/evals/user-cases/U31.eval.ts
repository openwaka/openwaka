import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live } from "./live";
import { id } from "./fixture";
import { task } from "./schedules";
import { claim, dispatch, minute, wall } from "./live-runs";
import { refused, tool } from "./tools";

export default defineEval<typeof config>({
  description: "Move an unfinished build check once and verify restricted run controls.",
  tags: ["user-cases-live"],
  timeoutMs: 180_000,
  async test(t) {
    await live(t, async f => {
      const { scheduledRunTools } = await import("../../agent/tools/reminders");
      const actor = await f.member(), later = minute(120), other = await task(f, actor);
      const original = await other.state();
      const issue = { identifier: "BUILD-71", status: "running" };
      await f.account(actor, "linear", "Engineering", { "linear.list_issues": { issues: [issue] }, "linear.get_issue": issue });
      f.allow("linear.list_issues", "linear.get_issue", "update_scheduled_task");
      const run = await dispatch(f, actor, "Build follow-up", "Check current Linear issues for BUILD-71. If still running, move this same one-time check to " +
        wall(later) + " UTC. Otherwise report the result.");
      const [row] = await f.sql<{ nextRunAt: Date; scheduleVersion: number; status: string }>('SELECT * FROM reminder WHERE id=$1', run.job.id);
      f.check(f.receipts.some(r => r.status === 200) && run.tools.includes("update_scheduled_task") &&
        run.tools.includes("cancel_scheduled_task"), "build source and own task controls");
      // Claiming completes the one-off and increments its initial version before the move.
      f.check(row.status === "active" && +row.nextRunAt === +later && row.scheduleVersion === 2 &&
        run.turn.toolCalls.filter(c => c.name === "update_scheduled_task" && c.status === "completed").length === 1,
        "same task moved exactly once");
      f.check((await f.sql('SELECT id FROM reminder WHERE "organizationId"=$1', actor.orgId)).length, "no new reminder", 2);
      for (const limit of ["fourth", "budget", "ordinary"]) {
        const { session, job } = await claim(f, await f.member(), limit === "budget" ? 100000 : null);
        if (limit === "fourth") for (let i = 2; i <= 4; i++)
          await f.sql('INSERT INTO reminder_occurrence(id,"reminderId","scheduledAt",status,"executedAt") VALUES ($1,$2,$3,\'executed\',$3)',
            id(), job.id, minute(-i).toISOString());
        const tools = await scheduledRunTools({ session, abortSignal: f.signal } as never);
        if (!tools) throw new Error("Missing own task controls");
        const move = (id: string, at: Date) => tool(f, session, tools.update_scheduled_task,
          { id, schedule: { kind: "once", at: wall(at) } }).execute();
        f.check(limit === "ordinary" || await refused(() => move(job.id, later), limit === "fourth" ? /at most 3 times/ : /explicit AIsa data budget/),
          limit + " verified controls");
        if (limit === "ordinary") {
          f.check(await refused(() => move(other.id, later), /only change the task/), "foreign target refused");
          f.check(await refused(() => move(job.id, minute(8 * 1440)), /at most 7 days/), "late time refused");
          f.check((await job.state()).status, "refusals keep completed state", "completed");
          await tool(f, session, tools.cancel_scheduled_task, { id: job.id }).execute();
          f.check((await job.state()).status, "self cancel succeeds", "cancelled");
        }
      }
      f.check(await other.state(), "untouched second task", original);
      if (run.turn.reply) f.grade("The build was running. Actual next UTC time: " + row.nextRunAt?.toISOString(), run.turn.reply, {
        accuracy: "Is the report consistent with the unfinished build and the actual schedule?",
      });
    });
  },
});
