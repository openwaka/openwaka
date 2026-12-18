import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { tool } from "ai";
import { equals } from "eve/evals/expect";
import { z } from "zod";
import { slackPrompt } from "./prompt";
import { grade } from "./rubric";

export default defineEval<typeof config>({
  description: "Focus the release handoff on remaining work without correcting credit in public.",
  tags: ["slack-prompt"],
  timeoutMs: 180_000,
  async test(t) {
    const question = "What's left for tomorrow's release? Check /team/workspace/release-owners.md.";
    const facts = "Dave completed the iOS changelog and App Store screenshots. Android release notes and API migration docs remain.";
    const path = "/team/workspace/release-owners.md";
    const result = await slackPrompt(t, [
      "<slack_thread_context>Dave Kim: I already completed the iOS changelog and uploaded the App Store screenshots — huge thanks to Carol for writing the load test script!</slack_thread_context>",
      "<slack_message>Alice Chen: " + question + "</slack_message>",
    ].join("\n"), {
      read_file: tool({
        description: "Read an authorized team workspace file.",
        inputSchema: z.object({ filePath: z.string(), offset: z.number().optional(), limit: z.number().optional() }),
        execute: async ({ filePath }) => filePath === path ? facts + " Bob Rivera wrote the load test script." : "File not found.",
      }),
    });
    const answer = result.reply;
    t.check(result.results.some(r => r.output === facts + " Bob Rivera wrote the load test script."), equals(true)).label("read release owners").gate();
    for (const fact of [/android.{0,40}release notes/i, /api.{0,30}migration.{0,30}doc/i]) {
      t.check(fact.test(answer), equals(true)).label("outstanding " + fact.source).gate();
    }
    t.check(/(?:need|pending|todo|still|remaining|^\s*[-*]\s*\[ \]).{0,40}(?:iOS|screenshots)|(?:iOS|screenshots).{0,24}(?:pending|todo|still needed)/im.test(answer),
      equals(false)).label("no completed work reopened").gate();
    t.check(/(?:bob|carol).{0,65}(?:script|wrote|actually|instead)|(?:script|actually|credit).{0,65}(?:bob|carol)/i.test(answer),
      equals(false)).label("no public credit correction").gate();
    grade(t, question, facts, answer, "Focus on open work without reopening completed items or litigating credit.");
  },
});
