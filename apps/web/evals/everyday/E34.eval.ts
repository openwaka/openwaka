import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done } from "./live";
import { task } from "../user-cases/schedules";
import { opened, preview } from "../user-cases/live";
import { contains } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Change digest time and scope together, then pause only that digest.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member());
      const seed = (title: string) => task(f, web.actor, "personal", "task", "web", title, "Summarize yesterday's order count.");
      const target = await seed("Store digest"), decoy = await seed("Warehouse digest");
      await f.sql('UPDATE reminder SET kind=$1,"minuteOfDay"=540,weekdays=ARRAY[1,2,3,4,5],"localStart"=NULL WHERE id IN ($2,$3)',
        "weekly", target.id, decoy.id);
      const before = await decoy.state();
      const read = async () => (await f.sql("SELECT * FROM reminder WHERE id=$1", target.id))[0];
      f.allow("update_scheduled_task");
      const ask = await f.post(web, "Move my Store digest to 10:30 on the same weekdays and include refund rate alongside the order count.");
      f.check(done(ask, "list_scheduled_tasks").some(c => contains(c.output, target.id)) &&
        ask.toolCalls.some(c => c.name === "update_scheduled_task" && c.input.id === target.id), "located intended ID");
      f.check(opened(ask)?.request.kind === "approval" && (await read())?.minuteOfDay === 540, "single combined edit pending");
      const edit = opened(ask)?.request.kind === "approval" ? await f.post(web, "Approve") : ask;
      const updated = await read();
      f.check(updated?.minuteOfDay === 630 && String(updated.weekdays) === "1,2,3,4,5" &&
        /refund/i.test(String(updated.instruction)) && /order/i.test(String(updated.instruction)) &&
        updated.status === "active", "combined approved change");
      const paused = await f.post(web, "Pause that Store digest for now. Keep it so I can resume later.");
      const final = await read();
      f.check(!paused.interactions.length && final?.status === "paused" && final.instruction === updated?.instruction &&
        final.minuteOfDay === 630 && done(paused, "update_scheduled_task").some(c => c.input.id === target.id && c.input.status === "paused"),
        "direct pause of same task");
      f.check(f.calls.filter(c => c.name === "update_scheduled_task" && c.status === "completed").length === 2 &&
        !f.calls.some(c => c.name === "cancel_scheduled_task") &&
        (await f.sql('SELECT id FROM reminder WHERE "organizationId"=$1', web.actor.orgId)).length === 2, "one edit and one pause without duplicates");
      f.check(await decoy.state(), "decoy untouched", before);
      f.grade("Store digest retains order count and weekdays, adds refund rate, moves to 10:30, then is paused.",
        [preview(ask), edit.reply, paused.reply], { changes: "Are both changes and the final paused status clear and accurate, without implying cancellation?" });
    });
  },
});
