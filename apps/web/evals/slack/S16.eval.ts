import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { checkBeforeFirstPost } from "./companions";
import { fixture } from "./fixture";
import { visibleText } from "./assertions";
import { bounded, until } from "./observe";

export default defineEval<typeof config>({
  description: "An unmentioned detail reaches the requester before Setall's first post.",
  tags: ["slack-live"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const gate = f.hold();
      const root = f.ts();
      const first = f.message("Draft a short task brief for the Q4 pricing review.", { ts: root });
      try {
        await bounded(gate.entered, "first real generation", t.abortSignal, 60_000);
        f.check(!f.accepted.length && !await f.cache("follow", f.rooms.room, root), "no early post or follow marker");
        const detail = await f.message("Bob owns it, Friday at 5 pm.", { thread: root, follow: true });
        f.check(detail.tasks > 0, "second signed event dispatched while active");
      } finally { gate.release(); }
      await first;
      const call = await until("generation with both details", () => f.models.find(m =>
        m.input.includes("Bob owns it") && m.input.includes("Q4 pricing review")), t.abortSignal, 60_000);
      f.check(call.active.sessionId, "same active session", f.models[0].active.sessionId);
      f.check(call.active.turnId, "same active turn", f.models[0].active.turnId);
      f.check((await f.settled(call)).outcome, "finished the revised brief", "completed");
      const observed = await bounded(t.target.attach(call.active.sessionId).nextTurn(), "consolidated brief", f.signal);
      observed.succeeded();
      const output = f.accepted.filter(p => p.channel === f.rooms.room && p.thread_ts === root);
      f.check(output.length, "one consolidated brief, no interrupted partial", 1);
      const reply = visibleText(output);
      f.check(/Q4/i.test(reply) && /pricing/i.test(reply) && (/Bob/i.test(reply) || reply.includes("<@" + f.users.bob + ">")) &&
        /Fri(?:day)?/i.test(reply) && /5(?::00)?\s*p\.?m|17:00/i.test(reply), "brief incorporates owner, topic and deadline");
      await checkBeforeFirstPost(f);
    });
  },
});
