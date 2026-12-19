#!/usr/bin/env node
import { baselineRunner } from "./eval-baseline-runner.mjs";
import baseline from "../apps/web/evals/everyday/baseline.json" with { type: "json" };

export { childIssues, freshRun } from "./eval-baseline-runner.mjs";
const { main, plan, inference, checkResults } = baselineRunner({
  suite: "everyday", baseline, flag: "WAKA_EVERYDAY_EVALS", example: "--live E05 E19 E08",
});
export { plan, inference, checkResults };
if (import.meta.main) await main();
