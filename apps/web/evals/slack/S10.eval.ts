import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { grade } from "./rubric";

export default defineEval<typeof config>({
  description: "Respond to a plain-name question and a contextual follow-up on the same hiring summary.",
  tags: ["slack-live"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const channel = f.rooms.room, thread = f.ts(90_000);
      const facts = "Hiring update: 37 engineers, 8 designers and 4 research hires.";
      await f.echo(channel, thread, facts, f.ts(30_000));
      const turns = [];
      for (const [actor, question] of [["bob", "Setall, how many engineers?"], ["alice", "Can you turn that into two sentences for the newsletter?"]] as const) {
        const result = await f.turn(question, { actor, channel, thread, follow: true });
        f.check(result.call.input.includes("37") && /37|thirty.seven/i.test(result.reply), "headcount survives the handoff");
        f.check(result.posts.length > 0 && result.posts.every(p => p.channel === channel && p.thread_ts === thread), "same followed thread");
        result.observed.notCalledTool("no_reply");
        turns.push("Setall to " + actor + ": " + result.reply);
      }
      grade(t, "Bob asks how many engineers. Alice then requests two sentences for the newsletter.", facts, turns.join("\n"), "Assess brevity, continuity and newsletter fit.");
    });
  },
});
