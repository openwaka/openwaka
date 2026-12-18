import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { seedTask, dispatchTask } from "./tasks";
import { control } from "./flows";

export default defineEval<typeof config>({
  description: "Conditional monitor uses isolated task memory and posts only above the threshold.",
  tags: ["slack-live"],
  timeoutMs: 360_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const { memoryGrant } = await import("../../agent/lib/memory-scope");
      const { placeholderEmail } = await import("../../agent/lib/slack-member");
      const root = f.ts(), channel = f.rooms.room, quirk = "cobalt-window";
      const task = await seedTask(f, channel, root, "Release failure monitor", { isolated: true, instruction:
        "Use team PostHog to query the current build failure rate. Only alert this thread if the rate exceeds 5%, including the observed percentage. Otherwise use no_reply. Save any new stable data collection quirk in task memory for future runs." });
      const organization = "The release health dashboard is called Northwind.";
      const personal = "Personal dashboard nickname is Elm.";
      await f.memory("organization", organization);
      await f.memory("personal", personal);
      const output = { failure_rate_percent: 1.2, data_collection: "Normal" };
      const account = await f.account("posthog", "team", { "posthog.run_query": output });
      const sessions = new Set<string>();
      for (const high of [false, true]) {
        if (high) Object.assign(output, { failure_rate_percent: 7.8, data_collection: "Permanent change: dashboards now use the " + quirk + " sampling window. " });
        const before = f.receipts.length;
        const run = await dispatchTask(f, task, high ? 1 : 2);
        const { turn, call, auth, posts } = await run.observe();
        sessions.add(run.sessionId);
        const grant = await memoryGrant("task", auth, f.signal, true);
        const org = await memoryGrant("organization", auth, f.signal, true);
        f.check(grant?.writable && grant.scope[1] === task.id && org?.writable === false && !await memoryGrant("personal", auth, f.signal, true) &&
          !await memoryGrant("channel", auth, f.signal, true) && call.input.includes(organization) && !call.input.includes(personal), "only task writable and organization readable");
        f.check(turn.status === "completed" && !turn.interactions.length && f.receipts.slice(before).some(r => r.actionId === "posthog.run_query" &&
          r.status === 200 && r.connectedAccountId === account), "authorized current reading without interactive question");
        if (!high) f.check(!posts.length && turn.toolCalls.some(c => c.name === "no_reply" && c.status === "completed"), "silent 1.2% check");
        else {
          f.check(posts.length === 1 && posts[0].channel === channel && posts[0].thread_ts === root && /7\.8\s*%/.test(posts[0].text), "7.8% alert at original destination");
          const memory = await f.memory("task", undefined, undefined, grant?.scope);
          f.check(memory?.content.includes(quirk) && !(await f.memory("personal"))?.content.includes(quirk) &&
            !(await f.memory("organization"))?.content.includes(quirk) &&
            !(await f.memory("channel", undefined, undefined, [f.org, "slack", f.team, channel]))?.content.includes(quirk), "new quirk persists only in task memory");
        }
      }
      f.check(sessions.size, "distinct occurrence sessions", 2);
      await control(f, async () => {
        const dm = await seedTask(f, f.rooms.dm, f.ts(), "Personal daily check", { isolated: true });
        f.script = () => "Daily check.";
        const { auth, call } = await (await dispatchTask(f, dm)).observe();
        f.check((await memoryGrant("personal", auth, f.signal, true))?.writable === false && call.input.includes(personal), "verified private isolated task reads personal memory");
        await f.sql('UPDATE "user" SET email=$1,"emailVerified"=false WHERE id=$2', placeholderEmail(f.team, f.users.alice), f.alice.user);
        for (const slot of ["organization", "personal", "channel", "task"] as const)
          f.check(!await memoryGrant(slot, auth, f.signal, true), "scheduled placeholder lacks " + slot);
      });
    });
  },
});
