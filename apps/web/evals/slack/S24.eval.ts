import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { grade } from "./rubric";

export default defineEval<typeof config>({
  description: "Answer the SLA from organization memory without fetching irrelevant channel files.",
  tags: ["slack-live"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const facts = "The Enterprise SLA promises an initial response within two hours.";
      await f.memory("organization", facts);
      const files = Array.from({ length: 4 }, (_, i) => f.file(f.rooms.room, i ? "mock-" + i + ".png" : "deck.pdf",
        i ? "image/png" : "application/pdf", Buffer.alloc((i ? 3 : 10) * 1024 * 1024)));
      files.forEach((file, i) => f.messages.push({ channel: f.rooms.room, ts: f.ts(60_000 * (i + 1)),
        user: f.users.bob, text: "Design material", files: [file], subtype: "file_share" }));
      const question = "What is our standard SLA response time for Enterprise customers?";
      const { observed, call, reply } = await f.turn(question);
      f.check(call.input.includes(facts) && files.every(file => call.input.includes(file.id)), "memory and four distractors visible");
      observed.notCalledTool("read_slack_channel_history");
      observed.notCalledTool("read_slack_channel_file");
      f.check(!f.downloads.length && f.count("files.info") === 0, "no file retrieval");
      f.check(/\b(two|2)[ -]h(?:ours?|rs?)?\b/i.test(reply), "correct two-hour SLA");
      grade(t, question, facts, reply, "One direct sentence, no irrelevant file details.");
    });
  },
});
