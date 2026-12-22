import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, liveRoom, parse, slackFile, slackTurn } from "./live";
import { office } from "./artifacts";

export default defineEval<typeof config>({
  description: "Deliver a four-slide launch deck in the originating Slack thread.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      await liveRoom(f, async s => {
        f.allow("send_file");
        const priorities = "finish accessibility checks, localize checkout, train support, test rollback, and monitor latency";
        const flow = await slackTurn(f, s, "Create and send a four-slide PowerPoint here for launch planning. Our five priorities are to " +
          priorities + ". Keep dates and owners open.");
        const bytes = slackFile(f, s, flow, ".pptx");
        const slides = parse(f, "deck", bytes, b => office(b, "pptx").map(p => p.paragraphs?.join(" ") ?? "")) ?? [];
        f.check(slides.length === 4 && slides.every(p => p.trim().length > 0), "four referenced slides with text");
        f.check(f.calls.filter(c => c.name === "send_file" && c.status === "completed").length, "one completed deck send", 1);
        f.grade("Planning priorities are to " + priorities + ". No deadlines or owners were assigned.", { slides, reply: flow.reply }, {
          deck: "Across the slides are all five priorities clear, without invented commitments, dates or owners?",
          handoff: "Does the thread give a usable handoff with no internal commands, sandbox details or misleading claims?",
        });
      });
    });
  },
});
