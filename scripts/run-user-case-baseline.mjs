#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { JUDGE_MODEL } from "../apps/web/evals/shared/judge.ts";
import { checkEvalModels, evalModel } from "./eval-model.mjs";
import { loadRootEnv, root } from "./root-env.mjs";
import { localDatabaseUrl } from "./local-db.mjs";
import baseline from "../apps/web/evals/user-cases/baseline.json" with { type: "json" };

const scenarios = group => baseline.scenarios.filter(s => s.group === group);
const runs = join(root, "apps/web/.eve/evals");

const args = import.meta.main ? process.argv.slice(2) : [];
const liveRun = args[0] === "--live";
const selected = args.slice(1).map(name => name.startsWith("U") ? name : "U" + name);
const dev = {};
if (liveRun) {
  for (const path of [".env.local", "apps/web/.env.local", ".env", "apps/web/.env"])
    loadRootEnv(dev, join(root, path));
  const liveIds = new Set(scenarios("live").map(s => s.id));
  if (selected.some(id => !liveIds.has(id)) || new Set(selected).size !== selected.length)
    throw new Error("Select distinct live IDs, e.g. --live U02 U03");
}
const apiKey = process.env.AI_GATEWAY_API_KEY || dev.AI_GATEWAY_API_KEY;
const oidc = liveRun && !apiKey && process.env.VERCEL_OIDC_TOKEN;
if (oidc && JSON.parse(Buffer.from(oidc.split(".")[1], "base64url")).environment !== "development")
  throw new Error("Only development Gateway credentials are allowed");

function inference(folder, id) {
  const { result } = JSON.parse(readFileSync(join(folder, "evals", id + ".json"), "utf8"));
  const line = result.logs?.findLast(s => s.startsWith('{"model":'));
  if (!line) return null;
  const { model, judge, requests } = JSON.parse(line);
  const calls = judge ? [...requests, judge] : requests;
  const costUsd = calls.every(c => c.usd != null && Number.isFinite(Number(c.usd)))
    ? Number(calls.reduce((sum, c) => sum + Number(c.usd), 0).toFixed(10)) : null;
  return { model, agentCalls: requests.length, judgeCalls: Number(!!judge), costUsd };
}

export function checkResults(group, summary, rows, selected = []) {
  const expected = scenarios(group).filter(s => !selected.length || selected.includes(s.id));
  const limits = baseline.groups[group];
  const total = selected.length || limits.total;
  const actual = new Map(rows.map(row => [row.id, row]));
  const issues = [];
  if (expected.length !== total || summary.totalEvals !== total || rows.length !== total || actual.size !== total ||
      summary.passed !== total || summary.failed !== 0 || summary.errored !== 0 || summary.skipped !== 0) {
    issues.push("unexpected counts, duplicates, failures, errors or skips");
  }
  if (!selected.length && (rows.reduce((sum, row) => sum + row.deterministic.passed, 0) < limits.deterministic ||
      rows.reduce((sum, row) => sum + row.semantic.passed, 0) < limits.semantic)) {
    issues.push("below the group gate floor");
  }
  for (const scenario of expected) {
    const row = actual.get("user-cases/" + scenario.id);
    if (!row || row.verdict !== scenario.verdict || row.error || row.failures.length ||
        row.deterministic.passed < scenario.deterministic || row.semantic.passed < scenario.semantic ||
        row.deterministic.passed !== row.deterministic.total || row.semantic.passed !== row.semantic.total) {
      issues.push(scenario.id + " missing or below its gate floor");
    }
  }
  return issues;
}

function lane(group) {
  const live = group === "live";
  const env = {};
  for (const key of ["PATH", "HOME", "USER", "TMPDIR", "PNPM_HOME", "COREPACK_HOME", "CI", "NODE_ENV",
    "VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV"]) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, {
    DATABASE_URL: localDatabaseUrl(process.env.WAKA_E2E_DATABASE_URL || process.env.DATABASE_URL, "waka_test_eval"),
    EVE_TELEMETRY_DISABLED: "1", NEXT_TELEMETRY_DISABLED: "1", TZ: "UTC",
    WAKA_MEMBER_EVALS: "1", WAKA_USER_CASE_EVALS: "1", WAKA_USER_CASE_MODE: live ? "live" : "protocol",
    WAKA_USER_CASE_GROUP: group, AI_GATEWAY_API_KEY: live ? apiKey || "" : "",
    ...(oidc && { VERCEL_OIDC_TOKEN: oidc }),
    WAKA_MODEL: live ? evalModel() : "",
  });
  mkdirSync(runs, { recursive: true });
  const before = new Set(readdirSync(runs));
  // Eve bundles each file it is asked for, so name the cases. baseline.test.ts checks that they match the files' tags.
  const targets = (live && selected.length ? selected : baseline.scenarios.filter(s => s.group === group).map(s => s.id)).map(id => "user-cases/" + id);
  const run = spawnSync("pnpm", ["--filter", "@waka/web", "evals", ...targets,
    "--strict", "--max-concurrency", "2"], { cwd: root, env, encoding: "utf8", maxBuffer: 16 * 1024 ** 2 });
  if (run.error) throw run.error;
  // Eve can fail before it writes a summary, and can pass every case and still exit with an error. Only its output says why.
  const broken = run.status !== 0 || /cleanup failed/i.test(run.stderr + run.stdout);
  if (broken && !live) console.error((run.stdout.slice(-4_000) + run.stderr.slice(-8_000)).trim());
  const fresh = readdirSync(runs).filter(name => !before.has(name));
  if (fresh.length !== 1) throw new Error(`Expected one fresh run, got ${fresh.length} (exit ${run.signal ?? run.status})`);
  const file = join(runs, fresh[0], "summary.json");
  const summary = JSON.parse(readFileSync(file, "utf8"));
  const rows = summary.evals.map(({ id, verdict, startedAt, completedAt, assertions, error }) => {
    const durationMs = Date.parse(completedAt) - Date.parse(startedAt);
    if (!Number.isFinite(durationMs) || durationMs < 0) throw new Error("Invalid timing for " + id);
    const gates = assertions.filter(a => a.severity === "gate");
    const failures = gates.filter(a => !a.passed || a.errored).map(({ name, message }) => live ? { name } : { name, message });
    if (assertions.some(a => a.errored)) process.exitCode = 1;
    const count = tests => ({ passed: tests.filter(a => a.passed && !a.errored).length, total: tests.length });
    const isJudge = a => a.name.startsWith("judge.") || a.key?.startsWith("judge.");
    const deterministic = count(gates.filter(a => !isJudge(a)));
    const semantic = count(gates.filter(isJudge));
    const metrics = live ? inference(join(runs, fresh[0]), id) : undefined;
    if (live && (!metrics?.agentCalls || metrics.agentCalls + metrics.judgeCalls > 12 ||
        !deterministic.total || (!!metrics.judgeCalls !== !!semantic.total))) process.exitCode = 1;
    return { id, verdict, durationMs, passedGates: gates.length - failures.length, gates: gates.length,
      deterministic, semantic, failures, metrics, error: live && error ? true : error };
  });
  const issues = checkResults(group, summary, rows, selected);
  console.log(JSON.stringify({ group, file, passed: summary.passed, total: summary.totalEvals, rows }));
  if (broken) issues.push(`Eve exit or cleanup failure (${run.signal ?? run.status})`);
  if (issues.length) throw new Error(`${group}: ${issues.join(", ")}`);
}

if (import.meta.main) {
  if (args.length && (!liveRun || !(apiKey || oidc)?.trim()))
    throw new Error("--live requires a development AI_GATEWAY_API_KEY or development Vercel OIDC");
  if (liveRun) await checkEvalModels(evalModel(), JUDGE_MODEL);
  for (const group of args.length ? ["live"] : ["core", "credit"]) {
    try { lane(group); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
