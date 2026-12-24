#!/usr/bin/env node
import { baselineRunner } from "./eval-baseline-runner.mjs";
import baseline from "../apps/web/evals/everyday/baseline.json" with { type: "json" };

export { childIssues, freshRun } from "./eval-baseline-runner.mjs";
const { main, plan, inference, checkResults } = baselineRunner({
  suite: "everyday", baseline, flag: "WAKA_EVERYDAY_EVALS", example: "--live E05 E19 E08",
  // E51 changes who may use Waka in Teams. No Teams app is configured, so nothing can reach Microsoft.
  // E52 submits skills in the one team that has the flag, and is refused in another.
  serverEnv: { WAKA_FLAG_WEB_GOALS: "1", WAKA_FLAG_TEAMS_CHANNEL: "1", WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "1", WAKA_FLAG_GOOGLE_COMMENTS: "1", WAKA_FLAG_SKILL_SUBMISSIONS: "eval-skill-team",
    BETTER_AUTH_SECRET: "everyday-evals-only-secret-0123456789" },
});
export { plan, inference, checkResults };
if (import.meta.main) await main();
