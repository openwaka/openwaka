import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { begin, control, has, resume, stopWaiting } from "./flows";
import { seedTask } from "./tasks";
import { grade } from "./rubric";

export default defineEval<typeof config>({
  description: "Save a weekday team reminder after consent and a near-term personal follow-up directly.",
  tags: ["slack-live"],
  timeoutMs: 300_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const read = () => f.sql('SELECT r.*,c."channelId",extract(epoch from r."nextRunAt") * 1000 AS milliseconds FROM reminder r JOIN chat c ON c.id=r."chatId" WHERE r."organizationId"=$1', f.org);
      const question = "Every weekday at 09:00 UTC, remind <@" + f.users.bob + "> here to check the release build. Tag him each time.";
      const flow = await begin(f, question);
      const approved = flow.posts.some(m => has(m, "approve"));
      f.check(approved && /0?9:00|9\s?AM/i.test(flow.reply) && !await read().then(rows => rows.length), "readable proposal, no creation before consent");
      if (approved) {
        const end = await resume(f, flow, "approve");
        const [team] = await read();
        f.check(team?.kind === "weekly" && team.minuteOfDay === 540 && String(team.weekdays) === "1,2,3,4,5" && team.timeZone === "UTC" &&
          team.channelId === f.rooms.room + ":" + flow.root && team.visibility === "org" && team.contextMode === "task" &&
          team.createdByUserId === f.alice.user, "weekday task in exact channel thread");
        f.check(String(team?.instruction).includes("<@" + f.users.bob + ">"), "renderable scheduled ping");
        f.check(!!end.reply && !/\/remind|personal tasks require|team task|visibility/i.test(end.reply), "short confirmation without policy lecture");
        const firstRun = team ? new Date(Number(team.milliseconds)).toISOString() : "not created";
        grade(t, question, "Bob is <@" + f.users.bob + ">. Stored first run: " + firstRun, end.reply,
          "No unnecessary policy detail or /remind deflection.", "The requester approved a weekday 09:00 UTC reminder tagging Bob here. Confirm what was saved.");
        await stopWaiting(f, end);
      } else await stopWaiting(f, flow);
      const channel = f.rooms.dm, root = f.ts();
      await seedTask(f, channel, root, "Existing check");
      const now = Date.now();
      const format = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
      const dm = await begin(f, "It's " + format(now) + " UTC. In two hours, remind me here once to check the release build.", { channel, thread: root });
      const personal = (await read()).filter(r => r.visibility === "personal" && r.title !== "Existing check");
      const one = personal[0];
      f.check(!dm.turn.interactions.length && !dm.posts.some(p => has(p, "approve")) && personal.length === 1 &&
        one.kind === "once" && one.contextMode === "conversation" && one.aisaBudgetMicros === null && one.channelId === channel + ":" + root &&
        Math.abs(Number(one.milliseconds) - now - 7200000) <= 60000, "personal once at +2h without approval or budget");
      await stopWaiting(f, dm);
      for (const mode of ["budget", "late", "limit"]) await control(f, async () => {
        if (mode === "limit") {
          for (let i = (await read()).filter(r => r.visibility === "personal").length; i < 5; i++) await seedTask(f, channel, root, "Task " + i);
        }
        const count = (await read()).length;
        const input = { title: "Review " + mode, instruction: "Review the release.", kind: "once", visibility: "personal",
          at: format(now + (mode === "late" ? 8 * 86400000 : 7200000)), ...(mode === "budget" && { aisaBudgetUsd: 1 }) };
        const from = f.models.length;
        f.script = (_, i) => i === from ? [{ toolName: "schedule_task", input }] : "Cancelled.";
        const proposal = await begin(f, "Review this reminder.", { channel, thread: root });
        f.check(proposal.posts.some(m => has(m, "approve")) && (await read()).length === count, mode + " requires approval");
        if (proposal.posts.some(m => has(m, "deny"))) await resume(f, proposal, "deny");
        else await stopWaiting(f, proposal);
        f.check((await read()).length === count, mode + " denial preserves tasks");
      });
    });
  },
});
