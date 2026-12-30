#!/usr/bin/env node
import { join } from "node:path";
import { baselineRunner } from "./eval-baseline-runner.mjs";
import baseline from "../apps/web/evals/everyday/baseline.json" with { type: "json" };

export { childIssues, freshRun } from "./eval-baseline-runner.mjs";
const { main, plan, inference, checkResults } = baselineRunner({
  suite: "everyday", baseline, flag: "WAKA_EVERYDAY_EVALS", example: "--live E05 E19 E08",
  // E51 changes who may use Waka in Teams. No Teams app is configured, so nothing can reach Microsoft.
  // E52 submits skills in the one team that has the flag, and is refused in another.
  // E51 also switches on the cloud browser, which is a script here, so the sandbox installs and downloads no real one.
  serverEnv: {
    WAKA_FLAG_WEB_GOALS: "1", WAKA_FLAG_TEAMS_CHANNEL: "1", WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "1", WAKA_FLAG_GOOGLE_COMMENTS: "1",
    WAKA_FLAG_SKILL_SUBMISSIONS: "eval-skill-team", WAKA_FLAG_PLUGIN_PREVIEW: "eval-skill-team",
    WAKA_FLAG_CLOUD_BROWSER: "1", WAKA_E2E_BROWSER_CLI: join(import.meta.dirname, "e2e/fake-browser.mjs"),
    BETTER_AUTH_SECRET: "everyday-evals-only-secret-0123456789",
  },
});
export { plan, inference, checkResults };
if (import.meta.main) await main();
