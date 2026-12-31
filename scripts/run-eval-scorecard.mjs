#!/usr/bin/env node
// Run the chosen eval suites through their own runners and print one scorecard. docs/testing.md ("Scorecard") explains it.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import webPackage from "../apps/web/package.json" with { type: "json" };
import { aggregate, caseIds, caseRow, compareModels, compareRuns, formatModels, formatRange, formatScorecard, missingRow, scorecard, suites } from "./eval-scorecard.mjs";
import { JUDGE_MODEL } from "../apps/web/evals/shared/judge.ts";
import { checkEvalModels, evalModel } from "./eval-model.mjs";
import { root } from "./root-env.mjs";

const eveRuns = join(root, "apps/web/.eve/evals");
const saved = join(root, "apps/web/.eve/scorecards");
const runners = { slack: "run-slack-baseline.mjs", "user-cases": "run-user-case-baseline.mjs", everyday: "run-everyday-baseline.mjs",
  workflows: "run-workflows-baseline.mjs", core: "run-core-baseline.mjs" };
const usage = `Usage:
  pnpm evals:scorecard --live [--model <provider/model>] [--runs 3] [--max-usd 5] [--cases <list.json>] [suite or suite/case ...]
                                                                     real model, costs money
  pnpm evals:scorecard --offline [suite or suite/case ...]           scripted replies, free
  pnpm evals:scorecard --from [--commit <sha>] <Eve run folder ...>  score saved results
  pnpm evals:scorecard --range <scorecard.json ...>                  compare runs of one version
  pnpm evals:scorecard --models [--cases <list.json>] <scorecard.json ...>
                                                                     compare models on one version
Suites: ${suites.join(", ")}. Without a suite, all five run.`;

const read = file => JSON.parse(readFileSync(file, "utf8"));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

/** Which cases each suite runs. `ids` stays empty for a whole suite, as its runner expects. */
export function plan(names, live) {
  const chosen = new Map();
  for (const name of names.length ? names : suites) {
    const [suite, id] = name.split("/");
    if (!suites.includes(suite) || id !== undefined && !caseIds(suite, live).includes(name)) throw new Error(`Unknown ${live ? "live" : "offline"} suite or case ${name}`);
    if (id && suite === "user-cases" && !live) throw new Error("The user-cases runner has no selection of offline cases. Run the whole suite");
    const ids = chosen.get(suite);
    if (ids && (!id || !ids.length || ids.includes(id))) throw new Error("Selected twice: " + name);
    chosen.set(suite, id ? [...ids ?? [], id] : []);
  }
  return [...chosen].map(([suite, ids]) => ({ suite, ids, expected: ids.length ? ids.map(id => suite + "/" + id) : caseIds(suite, live) }));
}

export function readRows(folders) {
  const rows = folders.flatMap(folder => read(join(folder, "summary.json")).evals.map(entry =>
    caseRow(entry, read(join(folder, "evals", entry.id + ".json")).result)));
  const names = rows.map(row => row.suite + "/" + row.case);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice) throw new Error("More than one result for " + twice);
  return rows;
}

function save(name, value) {
  mkdirSync(saved, { recursive: true });
  const file = join(saved, name + ".json");
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  console.log("\nSaved " + relative(root, file));
}

const stamp = date => date.toISOString().slice(0, 19).replaceAll(":", "-");

function runSuite({ suite, ids }, live, log) {
  mkdirSync(eveRuns, { recursive: true });
  const before = new Set(readdirSync(eveRuns));
  // The runner exits 1 when a case fails. That is a result here, so only missing results count as a broken run.
  const child = spawnSync(process.execPath, [join(root, "scripts", runners[suite]), ...live ? ["--live"] : [], ...ids], {
    // The runners resolve the same setting. Passing it on keeps one model for the whole scorecard.
    cwd: root, env: live ? { ...process.env, WAKA_MODEL: evalModel() } : process.env, stdio: ["ignore", log, log],
  });
  if (child.error) throw child.error;
  if (child.signal) throw new Error(`The ${suite} runner was stopped by ${child.signal}`);
  return readdirSync(eveRuns).filter(name => !before.has(name)).map(name => join(eveRuns, name));
}

function run(selection, live, maxUsd = Infinity) {
  const started = new Date(), name = stamp(started);
  const version = { commit: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain") !== "" };
  mkdirSync(saved, { recursive: true });
  const logFile = join(saved, name + ".log"), log = openSync(logFile, "wx");
  const rows = [], folders = [];
  let broken = false;
  try {
    for (const item of selection) {
      if (aggregate(rows).spentUsd >= maxUsd) {
        broken = true;
        rows.push(...item.expected.map(missingRow));
        console.error(`${item.suite}: not started, because this run has reached its limit of US$${maxUsd}`);
        continue;
      }
      console.error(`${item.suite}: running ${item.expected.length} ${live ? "live" : "offline"} cases${live ? " with " + evalModel() : ""}`);
      const fresh = runSuite(item, live, log).filter(folder => readdirSync(folder).includes("summary.json"));
      const found = readRows(fresh);
      const names = new Set(found.map(row => row.suite + "/" + row.case));
      rows.push(...found, ...item.expected.filter(id => !names.has(id)).map(missingRow));
      folders.push(...fresh.map(folder => relative(root, folder)));
      if (!found.length) {
        broken = true;
        console.error(`${item.suite}: no results. See ${relative(root, logFile)}`);
      }
    }
  } finally { closeSync(log); }
  const card = scorecard({ ...version, startedAt: started.toISOString(), completedAt: new Date().toISOString(),
    mode: live ? "live" : "offline", eveVersion: webPackage.dependencies.eve, eveRuns: folders }, rows);
  console.log(formatScorecard(card));
  save(name, card);
  return { card, broken };
}

function fromFolders(folders, commit) {
  const paths = folders.map(folder => resolve(folder));
  const summaries = paths.map(folder => read(join(folder, "summary.json")));
  const rows = readRows(paths);
  const ids = rows.map(row => row.suite + "/" + row.case);
  const modes = [true, false].filter(live => ids.every(id => suites.includes(id.split("/")[0]) && caseIds(id.split("/")[0], live).includes(id)));
  if (!ids.length || modes.length !== 1) throw new Error("Expected results of the five suites, all live or all offline");
  const dates = key => summaries.map(summary => summary[key]).sort();
  const card = scorecard({ commit: commit ? git("rev-parse", "--verify", commit + "^{commit}") : null, dirty: false, startedAt: dates("startedAt")[0],
    completedAt: dates("completedAt").at(-1), mode: modes[0] ? "live" : "offline", eveVersion: null, eveRuns: paths.map(path => relative(root, path)) }, rows);
  console.log(formatScorecard(card));
  save(stamp(new Date()) + "-from", card);
  return card;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    live: { type: "boolean" }, offline: { type: "boolean" }, from: { type: "boolean" }, range: { type: "boolean" },
    models: { type: "boolean" }, runs: { type: "string" }, commit: { type: "string" }, model: { type: "string" }, cases: { type: "string" }, "max-usd": { type: "string" },
  } });
  const modes = ["live", "offline", "from", "range", "models"].filter(mode => values[mode]);
  const runs = Number(values.runs ?? 1), maxUsd = Number(values["max-usd"] ?? Infinity);
  if (modes.length !== 1 || !Number.isInteger(runs) || runs < 1 || values.runs && !values.live && !values.offline || values.commit && !values.from ||
      values.model !== undefined && !(values.live && values.model.trim()) || values["max-usd"] !== undefined && !(values.live && maxUsd > 0) ||
      values.cases !== undefined && !values.live && !values.models ||
      (values.from || values.range || values.models) && !positionals.length) throw new Error(usage);
  // The list maps each case to the reason why it is there.
  const listed = values.cases === undefined ? [] : Object.keys(read(resolve(values.cases)));
  if (values.cases !== undefined && !listed.length) throw new Error("The case list is empty");
  if (values.models) return console.log(formatModels(compareModels(positionals.map(file => read(resolve(file))), listed)));
  if (values.model) process.env.WAKA_MODEL = values.model.trim();
  if (values.range) return console.log(formatRange(compareRuns(positionals.map(file => read(resolve(file))))));
  let cards;
  if (values.from) cards = [fromFolders(positionals, values.commit)];
  else {
    const selection = plan([...positionals, ...listed], Boolean(values.live));
    if (values.live) await checkEvalModels(evalModel(), JUDGE_MODEL);
    cards = [];
    for (let index = 1; index <= runs; index++) {
      if (runs > 1) console.log(`${index > 1 ? "\n" : ""}Run ${index} of ${runs}`);
      const { card, broken } = run(selection, Boolean(values.live), maxUsd);
      cards.push(card);
      // A suite that cannot start fails the same way again, while the others spend money.
      if (broken && index < runs) throw new Error("A suite gave no results or the limit was reached, so the remaining runs did not start");
    }
    if (runs > 1) console.log("\n" + formatRange(compareRuns(cards)));
  }
  // A failed case is a result. Only a scorecard with cases that have no grade is a failed command.
  if (cards.some(card => card.total.graded < card.total.cases)) process.exitCode = 1;
}

if (import.meta.main) {
  try { await main(); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
