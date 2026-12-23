import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defineEvalConfig } from "eve/evals";
import { localMemberEvalsEnabled } from "../agent/lib/eval-environment";
import { DEFAULT_WORKSPACE_MODEL_ID } from "../lib/model-catalog";

/** `pnpm evals proactive` needs no flags: naming the suite selects its local services. */
const proactive = process.argv.some(arg => /^proactive(\/|$)/.test(arg));

export default defineEvalConfig({
  maxConcurrency: 4,
  timeoutMs: 60_000,
  async setup() {
    // Eve imports every eval file before this. One that loads @waka/db at the top connects to the database from before the fixtures.
    if (localMemberEvalsEnabled(process.env) && "wakaDb" in globalThis) throw new Error("An eval file imports the database at its top level. Import it inside the test.");
    if (proactive) {
      Object.assign(process.env, { WAKA_MEMBER_EVALS: "1", WAKA_SLACK_EVALS: "1", WAKA_SLACK_EVAL_MODE: "live", WAKA_PROACTIVE_EVALS: "1" });
      process.env.WAKA_MODEL ||= DEFAULT_WORKSPACE_MODEL_ID;
      if (!localMemberEvalsEnabled(process.env)) throw new Error("Proactive cases run only on a local machine");
      const url = pathToFileURL(resolve("../../scripts/e2e/proactive-evals.mjs"));
      const { startProactiveEvals }: typeof import("../../../scripts/e2e/proactive-evals.mjs") = await import(url.href);
      return { ...await startProactiveEvals(), userCases: undefined };
    }
    if (process.env.WAKA_USER_CASE_EVALS === "1") {
      if (!localMemberEvalsEnabled(process.env) || process.env.WAKA_SLACK_EVALS === "1")
        throw new Error("User cases require exclusive local member evals");
      const url = pathToFileURL(resolve("../../scripts/e2e/user-case-evals.mjs"));
      const { startUserCaseEvals }: typeof import("../../../scripts/e2e/user-case-evals.mjs") = await import(url.href);
      return startUserCaseEvals();
    }
    if (process.env.WAKA_SLACK_EVALS === "1") {
      if (process.env.WAKA_SLACK_EVAL_MODE === "prompt") return;
      if (!localMemberEvalsEnabled(process.env)) throw new Error("Slack webhooks require local WAKA_MEMBER_EVALS=1");
      const url = pathToFileURL(resolve("../../scripts/e2e/slack-evals.mjs"));
      const { startSlackEvals }: typeof import("../../../scripts/e2e/slack-evals.mjs") = await import(url.href);
      return { ...await startSlackEvals(), userCases: undefined };
    }
    if (!localMemberEvalsEnabled(process.env)) return;
    // Eve bundles eval definitions into its cache. Load the harness in place so Drizzle finds its migrations.
    const url = pathToFileURL(resolve("../../scripts/e2e/member-evals.mjs"));
    const { startMemberEvals }: typeof import("../../../scripts/e2e/member-evals.mjs") = await import(url.href);
    return { ...await startMemberEvals(), slack: undefined, userCases: undefined };
  },
  teardown: async (fixtures) => fixtures?.close(),
  targetAuth: ({ kind, url }) => {
    if (kind !== "local" || !localMemberEvalsEnabled(process.env)) return;
    if (process.env.WAKA_USER_CASE_EVALS === "1" || process.env.WAKA_SLACK_EVALS === "1" && process.env.WAKA_SLACK_EVAL_MODE === "live") {
      process.env.EVE_BASE_URL = url.origin;
    }
    return { bearer: () => process.env.WAKA_EVAL_TOKEN! };
  },
});
