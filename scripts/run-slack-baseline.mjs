#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import baseline from "../apps/web/evals/slack/baseline.json" with { type: "json" };
import { checkEvalModels, evalModel } from "./eval-model.mjs";
import { loadRootEnv, root } from "./root-env.mjs";

const runs = join(root, "apps/web/.eve/evals");

/** The chosen cases of one lane. Without a choice, the whole lane. */
const chosen = (lane, selected) => baseline.scenarios.filter(s => s.lane === lane && (!selected.length || selected.includes(s.id)));

function runLane(lane, live, selected) {
  const env = {};
  for (const key of ["PATH", "HOME", "USER", "TMPDIR", "PNPM_HOME", "COREPACK_HOME", "CI", "NODE_ENV",
    "VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV", "DATABASE_URL", "WAKA_E2E_DATABASE_URL"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  Object.assign(env, {
    EVE_TELEMETRY_DISABLED: "1", NEXT_TELEMETRY_DISABLED: "1",
    AI_GATEWAY_API_KEY: live ? process.env.AI_GATEWAY_API_KEY : "",
    WAKA_MEMBER_EVALS: lane === "prompt" ? "0" : "1", WAKA_SLACK_EVALS: "1",
    WAKA_SLACK_EVAL_MODE: lane, WAKA_SLACK_EVAL_OFFLINE: live ? "0" : "1",
    ...(live && { WAKA_MODEL: evalModel() }),
  });
  // Eve names artifacts by completion time. Never fall back to the last successful run.
  mkdirSync(runs, { recursive: true });
  const before = new Set(readdirSync(runs));
  const concurrency = process.env.WAKA_SLACK_EVAL_CONCURRENCY || "4";
  // Eve bundles each file it is asked for, so name the lane's cases. baseline.test.ts checks that they match the files' tags.
  const cases = chosen(lane, selected).map(s => "slack/" + s.id);
  const result = spawnSync("pnpm", ["--filter", "@waka/web", "evals", ...cases, "--strict", "--max-concurrency", concurrency], {
    cwd: root, env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const fresh = readdirSync(runs).filter(name => !before.has(name));
  if (fresh.length !== 1) {
    throw new Error(`expected one new Eve run, found ${fresh.length}\n${result.stdout}${result.stderr}`);
  }
  const summary = JSON.parse(readFileSync(join(runs, fresh[0], "summary.json"), "utf8"));
  // Strict Eve exits 1 even for known judge misses. Still compare every case in both lanes.
  const expectedExit = live && (summary.failed > 0 || summary.scored > 0) ? 1 : 0;
  if (result.status !== expectedExit || result.stderr.includes("Eval cleanup failed")) {
    console.error(`Slack ${lane}: Eve exited with ${result.signal ?? result.status}\n${result.stdout}${result.stderr}`);
    process.exitCode = 1;
  }
  return summary;
}

export function compareLane(lane, summary, selected = []) {
  const expected = chosen(lane, selected);
  // The floors count a whole lane. Chosen cases are still compared one by one.
  const limits = selected.length ? { total: expected.length } : baseline.lanes[lane];
  const actual = new Map(summary.evals.map(e => [e.id, e]));
  const issues = [], rows = [];
  let gates = 0, deterministic = 0;
  for (const { id, verdict, deterministicPassed } of expected) {
    const result = actual.get("slack/" + id);
    const current = result?.verdict ?? "missing";
    const hard = result?.assertions.filter(a => a.severity === "gate") ?? [];
    const passed = hard.filter(a => a.passed && !a.errored).length;
    gates += passed;
    const checks = hard.filter(a => !a.name.startsWith("judge."));
    const clean = checks.length > 0 && checks.every(a => a.passed && !a.errored);
    if (clean) deterministic++;
    let change = "UNCHANGED";
    if ((verdict === "passed" && current !== "passed") || (deterministicPassed && !clean) ||
        result?.error || current === "skipped" || result?.assertions.some(a => a.errored)) {
      change = "REGRESSED";
      issues.push(id + (result ? " regressed" : " missing"));
    } else if (verdict !== "passed" && current === "passed") {
      change = "IMPROVED";
    }
    rows.push({ id, baseline: verdict, current, gates: passed + "/" + hard.length, change });
  }
  if (expected.length !== limits.total || summary.totalEvals !== limits.total ||
      summary.evals.length !== limits.total || actual.size !== limits.total ||
      summary.errored !== 0 || summary.skipped !== 0 || summary.passed !== rows.filter(r => r.current === "passed").length) {
    issues.push("unexpected counts, duplicate cases, errors or skips");
  }
  if ("minGates" in limits) {
    if (summary.passed !== limits.total || summary.failed !== 0 || gates < limits.minGates) {
      issues.push(`expected ${limits.total}/${limits.total} and at least ${limits.minGates} hard gates`);
    }
  } else {
    if (summary.passed < limits.minPasses) issues.push(`below the minimum of ${limits.minPasses}/${limits.total}`);
    if (limits.minDeterministicPasses && deterministic < limits.minDeterministicPasses) {
      issues.push(`expected ${limits.minDeterministicPasses} deterministic passes`);
    }
  }
  return { rows, issues, gates };
}

async function main() {
  const args = process.argv.slice(2), live = args[0] === "--live";
  const selected = args.slice(Number(live || args[0] === "--ci"));
  const lanes = live ? ["live", "prompt"] : ["protocol", "billing"];
  const known = lanes.flatMap(lane => chosen(lane, []).map(s => s.id));
  loadRootEnv();
  if (new Set(selected).size !== selected.length || selected.some(id => !known.includes(id)) || (live && !process.env.AI_GATEWAY_API_KEY?.trim())) {
    console.error("Usage: node scripts/run-slack-baseline.mjs [--ci|--live] [S01 ...] (distinct cases of that mode; --live requires a development AI_GATEWAY_API_KEY)");
    process.exitCode = 2;
    return;
  }
  if (live) await checkEvalModels(evalModel());
  for (const lane of lanes.filter(lane => chosen(lane, selected).length)) {
    try {
      const summary = runLane(lane, live, selected);
      const { rows, issues, gates } = compareLane(lane, summary, selected);
      if (live) console.table(rows);
      console.log(`Slack ${lane}: ${summary.passed}/${summary.totalEvals} passed, ${gates} hard gates passed, ${summary.errored} errors, ${summary.skipped} skipped`);
      if (issues.length) throw new Error(issues.join(", "));
    } catch (error) {
      console.error(`Slack ${lane}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) await main();
