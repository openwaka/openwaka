#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRootEnv, root } from "./root-env.mjs";
import { localDatabaseUrl } from "./local-db.mjs";

const core = "01 04 05 07 08 09 11 16 17 18 20 21 22 23 25 27 29 30 33 40 41 43 44 50".split(" ");
const groups = { core, credit: ["36", "38"] };
groups.live = Array.from({ length: 50 }, (_, i) => String(i + 1).padStart(2, "0"))
  .filter(id => !core.includes(id) && !groups.credit.includes(id));
const runs = join(root, "apps/web/.eve/evals");

const args = process.argv.slice(2);
const liveRun = args[0] === "--live";
const selected = args.slice(1).map(name => name.replace(/^U/, ""));
const dev = {};
if (liveRun) {
  for (const path of [".env.local", "apps/web/.env.local", ".env", "apps/web/.env"])
    loadRootEnv(dev, join(root, path));
  if (selected.some(id => !groups.live.includes(id)) || new Set(selected).size !== selected.length)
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

function lane(group) {
  const live = group === "live";
  const env = {};
  for (const key of ["PATH", "HOME", "USER", "TMPDIR", "PNPM_HOME", "COREPACK_HOME", "CI", "NODE_ENV",
    "VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV"]) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, {
    DATABASE_URL: localDatabaseUrl(process.env.WAKA_E2E_DATABASE_URL || process.env.DATABASE_URL, "waka_test_eval"),
    EVE_TELEMETRY_DISABLED: "1", NEXT_TELEMETRY_DISABLED: "1", ...(live && { TZ: "UTC" }),
    WAKA_MEMBER_EVALS: "1", WAKA_USER_CASE_EVALS: "1", WAKA_USER_CASE_MODE: live ? "live" : "protocol",
    WAKA_USER_CASE_GROUP: group, AI_GATEWAY_API_KEY: live ? apiKey || "" : "",
    ...(oidc && { VERCEL_OIDC_TOKEN: oidc }),
    WAKA_MODEL: live ? process.env.WAKA_MODEL || dev.WAKA_MODEL || "" : "",
  });
  mkdirSync(runs, { recursive: true });
  const before = new Set(readdirSync(runs));
  const ids = live && selected.length ? selected : groups[group];
  const targets = live && selected.length ? ids.map(id => "user-cases/U" + id) : ["user-cases", "--tag", "user-cases-" + group];
  const run = spawnSync("pnpm", ["--filter", "@waka/web", "evals", ...targets,
    "--strict", "--max-concurrency", "2"], { cwd: root, env, encoding: "utf8", maxBuffer: 16 * 1024 ** 2 });
  if (run.error) throw run.error;
  const fresh = readdirSync(runs).filter(name => !before.has(name));
  if (fresh.length !== 1) throw new Error(`Expected one fresh run, got ${fresh.length} (exit ${run.signal ?? run.status})`);
  const file = join(runs, fresh[0], "summary.json");
  const summary = JSON.parse(readFileSync(file, "utf8"));
  const expected = ids.map(id => "user-cases/U" + id);
  const rows = summary.evals.map(({ id, verdict, startedAt, completedAt, assertions, error }) => {
    const durationMs = Date.parse(completedAt) - Date.parse(startedAt);
    if (!Number.isFinite(durationMs) || durationMs < 0) throw new Error("Invalid timing for " + id);
    const gates = assertions.filter(a => a.severity === "gate");
    const failures = gates.filter(a => !a.passed || a.errored).map(({ name, message }) => live ? { name } : { name, message });
    if (verdict !== "passed" || error || !gates.length || failures.length || assertions.some(a => a.errored)) process.exitCode = 1;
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
  console.log(JSON.stringify({ group, file, passed: summary.passed, total: summary.totalEvals, rows }));
  if (summary.errored || summary.skipped || summary.totalEvals !== expected.length || rows.length !== expected.length ||
      expected.some(id => !rows.some(row => row.id === id)) || run.status !== (summary.failed ? 1 : 0) ||
      /cleanup failed/i.test(run.stderr + run.stdout)) throw new Error(`Invalid ${group} run (${run.signal ?? run.status})`);
}

if (args.length && (!liveRun || !(apiKey || oidc)?.trim()))
  throw new Error("--live requires a development AI_GATEWAY_API_KEY or development Vercel OIDC");
for (const group of args.length ? ["live"] : ["core", "credit"]) {
  try { lane(group); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
