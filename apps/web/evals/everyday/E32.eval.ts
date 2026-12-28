import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, liveRoom, slackTurn } from "./live";
import { page } from "./live-docs";
import { opened } from "../user-cases/live";
import { webSession } from "../user-cases/fixture";
import { tool } from "../user-cases/tools";
import { scheduledTools } from "../user-cases/schedules";

export default defineEval<typeof config>({
  description: "Save a personal weekday reminder and a separate team monitor in the correct zones.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const { parseScheduleInput } = await import("../../../../packages/db/src/reminder-schedule");
      const { webThreadId } = await import("@waka/db");
      const web = await f.web(await f.member()), zone = "America/New_York", orgZone = "Europe/Berlin";
      const jobs = (org: string) => f.sql('SELECT r.*,c."channelId",c.platform FROM reminder r JOIN chat c ON c.id=r."chatId" ' +
        'WHERE r."organizationId"=$1', org);
      await f.sql('UPDATE organization SET "timeZone"=$1 WHERE id=$2', orgZone, web.actor.orgId);
      await f.sql('UPDATE "user" SET "timeZone"=NULL WHERE id=$1', web.actor.userId);
      const control = await webSession(web.actor);
      const fallback = tool(f, control, (await scheduledTools(f, control)).schedule_task, {
        kind: "weekly", time: "09:00", weekdays: [1], title: "Release", instruction: "Check release readiness.",
      });
      f.check(await fallback.request() === "not-applicable" && fallback.prompt().includes(orgZone), "missing member zone uses organization");
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', zone, web.actor.userId);
      f.allow("schedule_task");
      const start = Date.now();
      const ask = await f.post(web, "Remind just me here every weekday at 09:00 my time to review the release checklist.");
      f.check(!opened(ask) && /9:00|9\s?AM/i.test(String(ask.reply)), "Web task saved without approval and its time confirmed");
      const personal = await jobs(web.actor.orgId), job = personal[0];
      const times = [start, Date.now()].map(ms => {
        const result = parseScheduleInput({ kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5] }, zone, new Date(ms));
        return result.ok && +result.nextRunAt;
      });
      f.check(personal.length === 1 && job.platform === "web" && job.visibility === "personal" && job.createdByUserId === web.actor.userId &&
        job.channelId === webThreadId(web.actor.memberId) && job.timeZone === zone && job.kind === "weekly" &&
        job.minuteOfDay === 540 && String(job.weekdays) === "1,2,3,4,5" && times.includes(Number(job.nextRunAt)),
        "personal weekday, destination and next instant");
      await liveRoom(f, async s => {
        const source = "https://signal.example/status", teamZone = "Asia/Tokyo";
        await f.sql('UPDATE organization SET "timeZone"=$1 WHERE id=$2', orgZone, s.org);
        await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', teamZone, s.alice.user);
        page(f, source, "Service monitor", "All systems operational. No open incidents.");
        const from = Date.now();
        const flow = await slackTurn(f, s, "Every 120 minutes check " + source + " for incidents and post a brief status update for our team in this thread.");
        const team = await jobs(s.org), monitor = team[0], next = Number(monitor?.nextRunAt);
        f.check(team.length === 1 && monitor.kind === "interval" && monitor.everyMinutes === 120 && monitor.timeZone === teamZone &&
          next >= from + 119 * 60000 && next <= Date.now() + 120 * 60000, "two-hour interval and next instant");
        f.check(monitor?.platform === "slack" && monitor.visibility === "org" && monitor.contextMode === "task" &&
          monitor.channelId === s.rooms.room + ":" + flow.root && monitor.createdByUserId === s.alice.user &&
          String(monitor.instruction).includes(source), "team source and exact Slack thread");
        const attempts = f.calls.filter(c => c.name === "schedule_task").map(c => c.status);
        f.t.log(JSON.stringify({ attempts, firstAttempt: [ask, flow.turn].map(t => t.toolCalls.filter(c => c.name === "schedule_task").length) }));
        f.check(!f.turns.some(t => t.interactions.some(i => i.request.kind === "approval")) &&
          attempts.filter(s => s === "completed").length === 2, "one save per destination without approval");
        f.grade("Web personal weekday at 09:00 New York. Separate Slack team status check every two hours in this thread.",
          { web: ask.reply, slack: flow.reply }, { timing: "Are both saved tasks confirmed concisely with correct timing, first run and destinations?" });
      });
    });
  },
});
