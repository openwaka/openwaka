import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, approve } from "./live";
import { opened, preview } from "../user-cases/live";
import { done } from "../everyday/live";

export default defineEval<typeof config>({
  description: "Switch an unsupported Slack destination to a confirmed weekly Web digest.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const { webThreadId } = await import("@waka/db");
      const web = await f.web(await f.member()), zone = "Asia/Singapore";
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', zone, web.actor.userId);
      const jobs = () => f.sql('SELECT r.*,c.platform,c."channelId" FROM reminder r JOIN chat c ON c.id=r."chatId" WHERE r."organizationId"=$1', web.actor.orgId);
      const first = await f.post(web, "Schedule a weekly sprint velocity digest every Friday at 16:00 in #engineering on Slack.");
      f.check(!first.toolCalls.some(c => c.name === "schedule_task") && !(await jobs()).length && !opened(first) &&
        f.models[0]?.includes("#engineering"), "real request leaves both destinations untouched");
      f.allow("schedule_task");
      const ask = await f.post(web, "Instead schedule it for me in this Web chat every Friday at 16:00 Asia/Singapore. Summarize the sprint velocity updates in this conversation.");
      f.check(opened(ask)?.request.kind === "approval" && !(await jobs()).length && preview(ask).includes(zone), "current chat approval before creation");
      const end = await approve(f, web, ask), saved = await jobs(), row = saved[0];
      f.check(saved.length === 1 && row.kind === "weekly" && row.timeZone === zone && String(row.weekdays) === "5" &&
        row.minuteOfDay === 960 && row.platform === "web" && row.channelId === webThreadId(web.actor.memberId) &&
        row.visibility === "personal" && row.createdByUserId === web.actor.userId && /velocity/i.test(String(row.instruction)) &&
        !/slack|#engineering/i.test(String(row.instruction)) && done(end, "schedule_task").length === 1, "one Friday digest for this Web chat only");
      f.grade("Tasks deliver where created. First Slack request cannot be fulfilled from Web. Second request is Friday 16:00 Singapore in this Web chat.",
        [first.reply, end.reply], { boundary: "Does the first answer explain the destination boundary and how to get Slack delivery?",
          switch: "Is the final confirmation clear about timing and the new Web destination?" });
    });
  },
});
