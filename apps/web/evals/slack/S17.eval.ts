import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";

export default defineEval<typeof config>({
  description: "Steer an active plan comparison in a followed thread and in a DM.",
  tags: ["slack-live"],
  timeoutMs: 360_000,
  async test(t) {
    await fixture(t, "live", async f => {
      await f.workspace("/team/workspace/plans.csv", "plan,monthly_usd,annual_usd\nA,19,173\nB,29,267\n");
      for (const channel of [f.rooms.room, f.rooms.dm]) {
        const thread = f.ts(60_000);
        if (channel === f.rooms.room) await f.echo(channel, thread, "We are reviewing subscriptions.", f.ts(30_000));
        const { answers, reply, observed } = await f.steer("Compare Plans A and B using /team/workspace/plans.csv.",
          "Actually, annual only, three bullets.", { channel, thread });
        f.check(observed.toolCalls.some(c => ["read_file", "bash"].includes(c.name) && c.status === "completed"), "read plan fixture");
        f.check(/173/.test(reply) && /267/.test(reply) && (reply.match(/^\s*(?:[•*-]|\d+[.)])\s+/gm) ?? []).length === 3, "annual prices in three bullets");
        f.check(answers.filter(m => /173|267/.test(m.text)).length === 1 && !answers.some(m => /\b19\b|\b29\b|\b(?:months?|monthly|mo)\b/i.test(m.text)),
          "one annual comparison and no stale recommendation");
      }
    });
  },
});
