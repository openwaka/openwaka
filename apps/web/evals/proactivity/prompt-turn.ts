import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateText, stepCountIs, type LanguageModelUsage, type ModelMessage, type StepResult, type ToolSet } from "ai";
import type { EveEvalContext } from "eve/evals";
import { equals } from "eve/evals/expect";

// Like preemptive-action.real.test.ts, exercise the shipped prompt with only in-memory tools.
// Eve's regular eval sessions have no authenticated workspace member or connected accounts.
// Eve bundles evals into node_modules/.cache, so the file-relative path only holds when run from source.
const locations = (file: string) => [
  fileURLToPath(new URL("../../agent/" + file, import.meta.url)),
  resolve(process.cwd(), "agent", file),
  resolve(process.cwd(), "apps/web/agent", file),
];

export async function instructionsForTurn(file = "instructions.md") {
  const path = locations(file).find(candidate => existsSync(candidate));
  if (!path) throw new Error(`agent/${file} not found; tried ${locations(file).join(", ")}`);
  return readFile(path, "utf8");
}

export type Usage = { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheWriteTokens: number };

export function tokens(usage: LanguageModelUsage): Usage {
  return {
    inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0,
    cachedInputTokens: usage.inputTokenDetails.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens ?? 0,
  };
}

// Sonnet 5.6 USD per million tokens, five-minute writes. SDK input includes both cache buckets.
// https://platform.claude.com/docs/en/about-claude/pricing
export function sonnetCost({ inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens }: Usage) {
  const fresh = Math.max(0, inputTokens - cachedInputTokens - cacheWriteTokens);
  return (fresh * 2 + cachedInputTokens * 0.1 + cacheWriteTokens * 2.5 + outputTokens * 10) / 1e6;
}

type Options = {
  cacheSystem?: boolean;
  model?: string;
  budget?: {
    maxOutputTokens: number;
    beforeStep(messages: ModelMessage[]): void;
    afterStep(step: StepResult<ToolSet>): void;
  };
};

export function turnInput(model: string, instructions: string, context: string, prompt: string | ModelMessage[], tools: ToolSet, cacheSystem = false) {
  if (!cacheSystem || !model.startsWith("anthropic/")) {
    return { system: [instructions, context].filter(Boolean).join("\n\n"), prompt, tools };
  }
  const providerOptions = { anthropic: { cacheControl: { type: "ephemeral" } } };
  const last = Object.keys(tools).at(-1);
  const messages: ModelMessage[] = context ? [{ role: "user", content: context }] : [];
  if (typeof prompt === "string") messages.push({ role: "user", content: prompt });
  else messages.push(...prompt);
  return {
    system: { role: "system" as const, content: instructions, providerOptions },
    prompt: messages,
    tools: last ? { ...tools, [last]: { ...tools[last], providerOptions: { ...tools[last].providerOptions, ...providerOptions } } } : tools,
  };
}

export async function promptTurn(t: EveEvalContext | undefined, prompt: string | ModelMessage[], tools: ToolSet, context = "", file = "instructions.md", options: Options = {}) {
  const instructions = await instructionsForTurn(file);
  const model = options.model || process.env.WAKA_MODEL?.trim() || "anthropic/claude-sonnet-5.5";
  const { budget } = options;
  const result = await generateText({
    model, ...turnInput(model, instructions, context, prompt, tools, options.cacheSystem),
    stopWhen: stepCountIs(10), abortSignal: t?.abortSignal,
    ...(budget && {
      maxRetries: 0, maxOutputTokens: budget.maxOutputTokens,
      // SDK telemetry callbacks swallow exceptions. Account here, before another request can start.
      prepareStep: ({ messages, steps }) => {
        const previous = steps.at(-1);
        if (previous) budget.afterStep(previous);
        budget.beforeStep(messages);
        return {};
      },
    }),
  });
  if (budget) budget.afterStep(result.steps.at(-1)!);
  const calls = result.steps.flatMap(step => step.toolCalls);
  const cost = result.steps.reduce((sum, step) => sum + Number(step.providerMetadata?.gateway?.cost ?? 0), 0);
  t?.log(JSON.stringify({ model, steps: result.steps.length, cost, tokens: result.totalUsage.totalTokens }));
  t?.log(JSON.stringify({ calls: calls.map(({ toolName, input }) => ({ toolName, input })), reply: result.text }));
  t?.check(result.finishReason, equals("stop")).label("completed the first reply");
  const usage = tokens(result.totalUsage);
  return { usage, costUsd: sonnetCost(usage), steps: result.steps.length, finished: result.finishReason === "stop",
    reply: result.text, calls, messages: result.steps.map(step => step.text).filter(text => text.trim()) };
}
