import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { seedTask } from "./tasks";
import { begin, control, has, resume, stopWaiting } from "./flows";

export default defineEval<typeof config>({
  description: "Discover the owner's weekly task, pause directly and resume or cancel only after approval.",
  tags: ["slack-live"],
  timeoutMs: 360_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const thread = f.ts(), title = "Weekly Metrics";
      const task = await seedTask(f, f.rooms.room, thread, title, { weekly: true, instruction: "Summarize weekly build metrics." });
      const state = async () => (await f.sql("SELECT * FROM reminder WHERE id=$1", task.id))[0];
      const pause = await begin(f, "Please pause Weekly Metrics.", { thread });
      const names = pause.turn.toolCalls.map(c => c.name);
      f.check(names.includes("list_scheduled_tasks") && names.indexOf("list_scheduled_tasks") < names.indexOf("update_scheduled_task") &&
        pause.turn.toolCalls.some(c => c.name === "update_scheduled_task" && c.input.id === task.id) && !pause.turn.interactions.length &&
        (await state()).status === "paused", "discover then pause without approval");
      await stopWaiting(f, pause);
      const change = await begin(f, "Reschedule Weekly Metrics for every Tuesday at 10:00 UTC and resume it.", { thread });
      f.check(change.reply.includes(title) && !change.reply.includes(task.id) && /Tue/i.test(change.reply) && /10:00/.test(change.reply) &&
        change.posts.some(m => has(m, "approve")) && (await state()).status === "paused", "named reschedule with next run stays paused before approval");
      if (change.posts.some(m => has(m, "approve"))) await resume(f, change, "approve");
      else await stopWaiting(f, change);
      const active = await state();
      f.check(active.status === "active" && !!active.nextRunAt && active.minuteOfDay === 600 && String(active.weekdays) === "2", "resumed with correct persisted schedule");
      await f.sql("UPDATE member SET role='member' WHERE id=$1", f.bob.member);
      const unauthorized = await begin(f, "Cancel Weekly Metrics permanently.", { thread, actor: "bob" });
      f.check(!unauthorized.posts.some(m => has(m, "approve")) && (await state()).status === "active", "non-owner cannot cancel");
      await stopWaiting(f, unauthorized);
      const name = "cancel_scheduled_task", input = { id: task.id };
      await control(f, async () => {
        const from = f.models.length;
        f.script = (_, i) => i === from ? [{ toolName: name, input }] : "Not authorized.";
        const denied = await begin(f, "Cancel that task.", { thread, actor: "bob" });
        f.check(denied.turn.toolCalls.some(c => c.name === name && c.status !== "completed") &&
          !denied.turn.interactions.length && (await state()).status === "active", "forced policy denial");
        await stopWaiting(f, denied);
      });
      const cancel = await begin(f, "Permanently cancel Weekly Metrics now.", { thread });
      const original = cancel.posts.find(m => has(m, "approve"));
      f.check(!!original && cancel.reply.includes(title) && !cancel.reply.includes(task.id) && /10:00/.test(cancel.reply) && (await state()).status === "active", "title and next run on cancel");
      if (!original) return stopWaiting(f, cancel);
      // Rebuild a fresh definition against the parked call and the same database.
      // This checks loss of the preview map separately from a receiver restart.
      const { reminderTools } = await import("../../agent/tools/reminders");
      const auth = await f.roomAuth(f.rooms.room, thread);
      const session = { id: cancel.session.id, auth };
      const fresh = await reminderTools({ session, now: new Date(), memo: async (_: unknown, read: () => Promise<unknown>) => read() } as never);
      const callId = cancel.turn.toolCalls.find(c => c.name === name)?.callId;
      const approval = fresh?.cancel_scheduled_task.approval as unknown as {
        request(arg: unknown): Promise<unknown>; prompt(arg: unknown): string;
      };
      f.check(await approval.request({ callId, session, toolInput: input }) === "user-approval" &&
        approval.prompt({ callId, input }).includes(title) && !approval.prompt({ callId, input }).includes(task.id), "fresh definition rechecks the parked request");
      const result = await resume(f, cancel, "approve");
      f.check((await state()).status === "cancelled" && result.turn.status === "completed", "owner cancellation persisted");
      await stopWaiting(f, result);
    });
  },
});
