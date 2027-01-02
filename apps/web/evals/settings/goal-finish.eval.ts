import { generateText, stepCountIs, tool } from "ai";
import { defineEval } from "eve/evals";
import { equals } from "eve/evals/expect";
import type { z } from "zod";
import { DEFAULT_WORKSPACE_MODEL_ID } from "../../lib/default-model";
import { instructionsForTurn } from "../proactivity/prompt-turn";

export default defineEval({
  description: "A Slack goal delivers the comparison in finish without writing it in the thread first.",
  timeoutMs: 120_000,
  async test(t) {
    const { goal } = await import("../../agent/tools/goal");
    const model = process.env.WAKA_MODEL?.trim() || DEFAULT_WORKSPACE_MODEL_ID;
    const finished: string[] = [];
    const { steps } = await generateText({
      model, abortSignal: t.abortSignal,
      system: await instructionsForTurn(),
      prompt: "This is an internal Slack thread. The owner just approved the goal to compare both stores' confirmed orders " +
        "in a table in this thread. The final counts are Port 137 and Harbor 264. The goal is active. Do the first step now.",
      tools: {
        goal: tool({
          description: goal.description, inputSchema: goal.inputSchema as z.ZodType<{ action: string; result?: string }>,
          execute: async input => {
            if (input.action !== "finish") return { status: "active", doneWhen: "Post the comparison table here." };
            finished.push(input.result ?? "");
            return { status: "completed", resultPosted: true };
          },
        }),
      },
      stopWhen: [stepCountIs(5), () => finished.length > 0],
    });
    const chat = steps.map(step => step.text).join("\n");
    t.log(JSON.stringify({ model, chat, finished, cost: steps.reduce((sum, step) => sum + Number(step.providerMetadata?.gateway?.cost ?? 0), 0) }));
    t.check(finished.length, equals(1)).label("finishes once");
    t.check(/Port.*\b137\b/i.test(finished[0]) && /Harbor.*\b264\b/i.test(finished[0]), equals(true)).label("both rows are in the saved result");
    t.check(/\b(137|264)\b/.test(chat), equals(false)).label("no comparison in assistant text before finish");
  },
});
