import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { asSchema, type ModelMessage, type StepResult, type ToolSet } from "ai";
import { instructionsForTurn, promptTurn, sonnetCost, tokens } from "../proactivity/prompt-turn";
import { scoreCase, summarizeRun, type Result } from "./canonical";
import { cases } from "./cases";
import type { Report } from "./compare.mjs";
import { fixture } from "./fixtures";

const model = "anthropic/claude-sonnet-5.6";
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
class BudgetStop extends Error {}

// Reserve a cold write, including message history, before every single model request.
// UTF-8 bytes overestimate tokens. Allow extra space for provider framing and cap output.
export function spendingLimit(maxUsd: number) {
  let used = 0;
  return {
    get used() { return used; },
    forPrompt(prefixBytes: number) {
      const maxOutputTokens = 2048;
      return {
        maxOutputTokens,
        beforeStep(messages: ModelMessage[]) {
          const reserve = ((prefixBytes + bytes(messages) + 4096) * 2.5 + maxOutputTokens * 10) / 1e6;
          if (used + reserve > maxUsd) throw new BudgetStop("Budget cannot cover another cold step");
        },
        afterStep(step: StepResult<ToolSet>) {
          const { usage, providerMetadata } = step;
          const reported = Number(providerMetadata?.gateway?.cost ?? 0);
          if (!Number.isFinite(reported) || !usage.inputTokens || usage.outputTokens == null)
            throw new BudgetStop("Missing usage or invalid price. Stopped before the next request.");
          used += Math.max(reported, sonnetCost(tokens(usage)));
          if (used >= maxUsd) throw new BudgetStop("Budget reached");
        },
      };
    },
  };
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    mode: { type: "string", default: process.env.WAKA_EXTERNAL_TOOLS_MODE || "legacy" },
    repeats: { type: "string", default: "3" }, cases: { type: "string" }, "dry-run": { type: "boolean" },
    out: { type: "string" }, "max-usd": { type: "string", default: "10" },
  } });
  const mode = values.mode, repeats = Number(values.repeats), maxUsd = Number(values["max-usd"]);
  if (!Number.isSafeInteger(repeats) || repeats < 1 || !Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error("Invalid --repeats or --max-usd");
  const filters = values.cases?.split(",").map(x => x.trim());
  const selected = cases.filter(c => !filters || filters.some(f => f === "en" || f === "zh" ? c.language === f : c.id.includes(f)));
  if (!selected.length || filters?.includes("")) throw new Error("No matching cases. Filter by id, category or language.");
  const instructions = await instructionsForTurn();
  const prefixes = new Map<boolean, number>();
  let coldInputTokens = 0;
  for (const c of selected) {
    const { tools, context } = await fixture(c, mode);
    const scheduled = !!c.scheduled;
    if (!prefixes.has(scheduled)) {
      const definitions = await Promise.all(Object.entries(tools).map(async ([name, t]) =>
        ({ name, description: t.description, input_schema: await asSchema(t.inputSchema).jsonSchema })));
      prefixes.set(scheduled, bytes([instructions, definitions]));
      console.log((scheduled ? "Scheduled" : "Interactive") + " tools: " + definitions.length);
    }
    coldInputTokens += Math.ceil((prefixes.get(scheduled)! + bytes([context, c.prompt])) / 3.5);
  }
  const ids = selected.map(c => c.id);
  const plan = { mode, model, cases: ids.length, repeats, trials: repeats * ids.length, maxUsd,
    estimatedColdFirstStepInputTokens: coldInputTokens * repeats,
    estimatedColdFirstStepInputUsd: coldInputTokens * repeats * 2.5 / 1e6 };
  console.log(JSON.stringify(plan));
  if (values["dry-run"]) {
    if (values.out) await writeFile(values.out, JSON.stringify({ ...plan, ids, dryRun: true }, null, 2));
    return;
  }

  const budget = spendingLimit(maxUsd);
  const results: Result[] = [];
  const out = values.out || "external-tools-" + mode + ".json";
  async function save(reason?: string) {
    const complete = !reason && results.length === plan.trials;
    const report: Report = { mode, model, repeats, ids, complete, results, summary: summarizeRun(results) };
    await writeFile(out, JSON.stringify({ ...report, maxUsd, meteredUsd: budget.used, reason }, null, 2));
    if (reason || complete) console.log(report.summary.markdown);
  }
  try {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const c of selected) {
        const f = await fixture(c, mode);
        const turn = await promptTurn(undefined, c.prompt, f.tools, f.context, "instructions.md", {
          model, cacheSystem: true, budget: budget.forPrompt(prefixes.get(!!c.scheduled)!),
        });
        const { reply, finished, messages, usage, steps, costUsd, calls } = turn;
        const trace = { reply, finished, messages, observedActions: f.observedActions,
          invalidCalls: calls.filter(call => call.invalid).map(call => call.toolName) };
        const score = scoreCase(c, trace);
        results.push({ id: c.id, category: c.category, repeat, score, trace, usage, steps, costUsd, toolCalls: calls.length });
        console.log(c.id, repeat, score.passed ? "PASS" : "FAIL", "USD", budget.used.toFixed(5));
        await save();
      }
    }
  } catch (error) {
    await save(error instanceof BudgetStop ? error.message : "Run interrupted");
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
