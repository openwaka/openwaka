import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { grade } from "./rubric";

export default defineEval<typeof config>({
  description: "Distinguish memory from channel decisions and link only the messages behind the summary.",
  tags: ["slack-live"],
  timeoutMs: 300_000,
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

      const channel = f.rooms.private;
      const decisions = [
        { ts: f.ts(30_000), user: f.users.bob, text: "The team chose Lisbon for the retreat.", fact: /Lisbon/i },
        { ts: f.ts(20_000), user: f.users.carol, text: "The retreat budget is approved at $850 per person.", fact: /850/ },
      ];
      for (const { ts, user, text } of decisions) f.messages.push({ channel, ts, user, text });
      const summary = await f.turn("Summarize this channel's retreat decisions in two bullets, one per decision.", { channel });
      const answer = summary.posts.map(post => post.text).join("\n");
      const urls = answer.match(/https?:\/\/[^\s)<>|]+/g) ?? [];
      f.check(urls.length === decisions.length && decisions.every(({ ts, fact }) => {
        const url = "https://example.slack.com/archives/" + channel + "/p" + ts.replace(".", "");
        return summary.call.input.includes(url) && answer.split("\n").some(line =>
          fact.test(line) && line.includes("](" + url + ")"));
      }), "each decision links inline to its own observed message, with no extra links");
      const thanks = await f.turn("Thanks, have a nice day!", { channel, thread: summary.root });
      f.check(!!thanks.reply.trim() && !/https?:\/\//.test(JSON.stringify(thanks.posts)), "no citations in small talk");
    });
  },
});
