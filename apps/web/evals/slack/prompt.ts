import { readFile } from "node:fs/promises";
import { generateText, stepCountIs, type ToolSet } from "ai";
import type { EveEvalContext } from "eve/evals";
import { equals } from "eve/evals/expect";
import { DEFAULT_WORKSPACE_MODEL_ID } from "../../lib/model-catalog";

export async function slackPrompt(t: EveEvalContext, prompt: string, tools: ToolSet, instructions = "") {
  if (process.env.WAKA_SLACK_EVALS !== "1") return t.skip("Requires WAKA_SLACK_EVALS=1");
  if (process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_TARGET_ENV || process.env.NODE_ENV === "production" ||
      t.target.kind !== "local" || process.env.WAKA_SLACK_EVAL_MODE !== "prompt") throw new Error("Requires local Slack prompt mode");
  const model = process.env.WAKA_MODEL || DEFAULT_WORKSPACE_MODEL_ID;
  const result = await generateText({
    model, tools, prompt, abortSignal: t.abortSignal, stopWhen: stepCountIs(10),
    system: await readFile("agent/instructions.md", "utf8") + "\nYou are replying in a verified internal Slack channel.\n" + instructions,
  });
  const calls = result.steps.flatMap(step => step.toolCalls);
  const results = result.steps.flatMap(step => step.toolResults);
  t.log(JSON.stringify({ model, calls: calls.map(c => [c.toolName, c.toolCallId]), usage: result.totalUsage,
    costs: result.steps.map(step => step.providerMetadata?.gateway?.cost), reply: result.text }));
  await t.require(result.finishReason, equals("stop"));
  await t.require(!!result.text.trim(), equals(true));
  return { calls, results, reply: result.steps.map(step => step.text).join("\n") };
}
