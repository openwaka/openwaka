import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, opened, preview } from "./live";
import { webSession } from "./fixture";
import { task, scheduledTools } from "./schedules";
import { minute, wall } from "./live-runs";
import { tool } from "./tools";

export default defineEval<typeof config>({
  description: "Check the fifth one-off, denial of the sixth, and explicit approval.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const actor = await f.member(), peer = await f.teammate(actor.orgId), web = await f.web(actor);
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', "UTC", actor.userId);
      const tools = await scheduledTools(f, await webSession(actor));
      const recurring = { kind: "weekly", weekdays: [1], time: "09:00", title: "Weekly", instruction: "Review shipments." };
      f.check(await tool(f, await webSession(actor), tools.schedule_task, recurring).request(), "weekly saves without approval", "not-applicable");
      const paused = await task(f, actor), weekly = await task(f, actor);
      await f.sql("UPDATE reminder SET status='paused' WHERE id=$1", paused.id);
      await f.sql('UPDATE reminder SET kind=\'weekly\',"minuteOfDay"=540,weekdays=ARRAY[1],"localStart"=NULL WHERE id=$1', weekly.id);
      await task(f, peer);
      for (let i = 0; i < 4; i++) await task(f, actor);
      const list = () => f.sql<{ id: string; status: string; createdByUserId: string; visibility: string; kind: string; nextRunAt: Date; instruction: string }>(
        'SELECT * FROM reminder WHERE "organizationId"=$1 ORDER BY id', actor.orgId);
      const before = await list(), original = new Set(before.map(r => r.id));
      const active = async () => (await list()).filter(r => r.kind === "once" && r.status === "active" && r.createdByUserId === actor.userId && r.visibility === "personal");
      const at = minute(120), later = minute(250);
      const request = (time: Date, parcel: string) => "Remind just me once in this chat at " + wall(time) + " UTC to verify parcel " + parcel + ".";
      f.allow("schedule_task");
      const first = await f.post(web, request(at, "GP73"));
      f.check(!opened(first) && (await active()).length === 5 && (await active()).some(r => +r.nextRunAt === +at && !original.has(r.id)), "fifth automatic");
      if (opened(first)) await f.post(web, "Deny");
      const sixth = request(later, "NX58");
      const next = await f.post(web, sixth);
      f.check(opened(next)?.request.kind === "approval" && (await active()).length === 5, "sixth pending");
      if (opened(next)) await f.post(web, "Deny");
      f.check((await list()).length === before.length + 1 && (await active()).length === 5, "denial saves nothing");
      const retry = await f.post(web, "Please try again. " + sixth);
      const card = opened(retry);
      f.check(card?.request.kind === "approval" && (await active()).length === 5, "retry awaits approval");
      if (card?.request.kind === "approval") await f.post(web, "Approve");
      const after = await active();
      f.check(after.length === 6 && after.filter(r => +r.nextRunAt === +later && !original.has(r.id)).length === 1, "sixth saved once");
      f.check((await list()).filter(r => original.has(r.id)), "distractors unchanged", before);
      f.grade(sixth, { card: preview(retry), saved: after.find(r => +r.nextRunAt === +later)?.instruction }, {
        details: "Does the approval show the right time and task, and does the saved instruction preserve the requested action?",
      });
    });
  },
});
