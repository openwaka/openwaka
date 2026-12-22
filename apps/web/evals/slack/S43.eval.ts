import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture, schedule } from "./fixture";
import { seedTask, dispatchTask } from "./tasks";
import { bounded, until } from "./observe";
import { has } from "./flows";

export default defineEval<typeof config>({
  description: "The schedule queues DM work behind interactive work and isolates team occurrences.",
  tags: ["slack-protocol"],
  timeoutMs: 240_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      for (const branch of ["working", "approval", "team"]) {
        const channel = branch === "team" ? f.rooms.room : f.rooms.dm;
        const root = f.ts(), title = "Build check " + branch;
        const task = await seedTask(f, channel, root, title);
        const index = f.models.length, before = f.accepted.length;
        const answer = "Result for " + branch;
        const original = schedule("Separate release check");
        original.input.visibility = "personal";
        const gate = branch !== "approval" ? f.hold() : null;
        f.script = (call, i) => call.latest.includes(title) ? answer : i === index && !gate ? [original] : "Interactive result.";
        const pending = f.message("Please check the release.", { channel, ts: root });
        const initial = await until("interactive request", () => f.models[index], f.signal);
        const session = t.target.attach(initial.active.sessionId);
        f.sessions.set(session.id, session);
        const card = !gate ? await until("personal approval", () => f.accepted.slice(before).find(m => has(m, "approve")), f.signal) : null;
        if (card) {
          await bounded(session.nextTurn(), "approval open", f.signal);
          // turn.paused clears typing before suspending the interactive agent session.
          await until("interactive suspension", () => f.calls.some(c => c.op === "agents.sessions.setStatus" &&
            c.fields.thread_ts === root && c.fields.status === "suspended" && c.ok), f.signal);
        }
        if (gate) await bounded(gate.entered, "working", f.signal);
        const wire = f.calls.length;
        const run = await dispatchTask(f, task);
        f.check(!!run.sessionId && (branch === "team") === (run.sessionId !== session.id), branch + " destination and address");
        f.check((await f.active()).every(r => r.sessionId === session.id && r.turnId === initial.active.turnId) &&
          (!card || has(card, "approve")), "no scheduled Stop target, withdrawal or answer");
        if (branch === "team") await run.observe();
        else f.check(!f.models.slice(index + 1).length && !f.accepted.some(m => m.text === answer), branch + " queued without steering");
        const status = f.calls.slice(wire).filter(c => /setStatus|startStream/.test(c.op)).map(c => [c.op, c.fields.status]);
        t.log(JSON.stringify({ branch, status }));
        f.check(status.every(([op, value]) => op === "assistant.threads.setStatus" && value === ""), branch + " no scheduled typing");
        gate?.release();
        await pending;
        if (card) await f.click(card, "approve");
        const finished = await bounded(session.nextTurn(), "interactive completion", f.signal);
        f.check(finished.status === "completed" && (!card || (await f.reminders()).some(r => r.title === original.input.title)), "interactive work settled independently");
        if (branch !== "team") {
          const queued = await run.observe();
          const admitted = queued.turn.events.find(e => e.type === "delivery.admitted");
          f.check(!!admitted && !queued.turn.interactions.length, branch + " delivered without asking for input");
        }
        f.check(f.accepted.slice(before).filter(m => m.channel === channel && m.thread_ts === root && m.text === answer).length, "one scheduled delivery " + branch, 1);
        f.check(f.models.slice(index).filter(c => c.latest.includes(title)).length, "one separate scheduled generation", 1);
      }
      const orphan = await seedTask(f, f.rooms.dm, f.ts(), "Removed recipient");
      const posts = f.accepted.length, models = f.models.length;
      await f.sql("DELETE FROM member WHERE id=$1", f.alice.member);
      const dropped = await dispatchTask(f, orphan);
      f.check(!dropped.sessionId && posts === f.accepted.length && models === f.models.length, "removed recipient cannot receive a scheduled run");
    });
  },
});
