#!/usr/bin/env node
import { baselineRunner } from "./eval-baseline-runner.mjs";
import baseline from "../apps/web/evals/workflows/baseline.json" with { type: "json" };

export { childIssues, freshRun } from "./eval-baseline-runner.mjs";
const { main, plan, inference, checkResults } = baselineRunner({
  suite: "workflows", baseline, flag: "WAKA_WORKFLOWS_EVALS", example: "W01 W43",
});
export { plan, inference, checkResults };
if (import.meta.main) await main();
