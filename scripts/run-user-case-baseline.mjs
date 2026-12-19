#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./root-env.mjs";
import { localDatabaseUrl } from "./local-db.mjs";

const core = "01 04 05 07 08 09 11 16 17 18 20 21 22 23 25 27 29 30 33 40 41 43 44 50".split(" ");
const groups = { core, credit: ["36", "38"] };
groups.live = Array.from({ length: 50 }, (_, i) => String(i + 1).padStart(2, "0"))
  .filter(id => !core.includes(id) && !groups.credit.includes(id));
const runs = join(root, "apps/web/.eve/evals");

function lane(group) {
  const live = group === "live";
  const env = {};
  for (const key of ["PATH", "HOME", "USER", "TMPDIR", "PNPM_HOME", "COREPACK_HOME", "CI", "NODE_ENV",
    "VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV"]) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, {
    DATABASE_URL: localDatabaseUrl(process.env.WAKA_E2E_DATABASE_URL || process.env.DATABASE_URL, "waka_test_eval"),
    EVE_TELEMETRY_DISABLED: "1", NEXT_TELEMETRY_DISABLED: "1",
    WAKA_MEMBER_EVALS: "1", WAKA_USER_CASE_EVALS: "1", WAKA_USER_CASE_MODE: live ? "live" : "protocol",
    WAKA_USER_CASE_GROUP: group, AI_GATEWAY_API_KEY: live ? process.env.AI_GATEWAY_API_KEY : "",
  });
  mkdirSync(runs, { recursive: true });
  const before = new Set(readdirSync(runs));
  const run = spawnSync("pnpm", ["--filter", "@waka/web", "evals", "user-cases", "--tag", "user-cases-" + group,
    "--strict", "--max-concurrency", "2"], { cwd: root, env, encoding: "utf8", maxBuffer: 16 * 1024 ** 2 });
  if (run.error) throw run.error;
  const fresh = readdirSync(runs).filter(name => !before.has(name));
  if (fresh.length !== 1) throw new Error(`Expected one fresh run, got ${fresh.length}\n${run.stdout}${run.stderr}`);
  const file = join(runs, fresh[0], "summary.json");
  const summary = JSON.parse(readFileSync(file, "utf8"));
  const expected = groups[group].map(id => "user-cases/U" + id);
  const rows = summary.evals.map(({ id, verdict, startedAt, completedAt, assertions, error }) => {
    const durationMs = Date.parse(completedAt) - Date.parse(startedAt);
    if (!Number.isFinite(durationMs) || durationMs < 0) throw new Error("Invalid timing for " + id);
    const gates = assertions.filter(a => a.severity === "gate");
    const failures = gates.filter(a => !a.passed || a.errored).map(({ name, message }) => ({ name, message }));
    if (verdict !== "passed" || error || !gates.length || failures.length || assertions.some(a => a.errored)) process.exitCode = 1;
    return { id, verdict, durationMs, passedGates: gates.length - failures.length, gates: gates.length, failures, error };
  });
  console.log(JSON.stringify({ group, file, passed: summary.passed, total: summary.totalEvals, rows }));
  if (summary.errored || summary.skipped || summary.totalEvals !== expected.length || rows.length !== expected.length ||
      expected.some(id => !rows.some(row => row.id === id)) || run.status !== (summary.failed ? 1 : 0) ||
      /cleanup failed/i.test(run.stderr + run.stdout)) throw new Error(`Invalid ${group} run (${run.signal ?? run.status})\n${run.stderr}`);
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--live" || !process.env.AI_GATEWAY_API_KEY?.trim()))
  throw new Error("Only --live with a development AI_GATEWAY_API_KEY is supported");
for (const group of args.length ? ["live"] : ["core", "credit"]) {
  try { lane(group); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
