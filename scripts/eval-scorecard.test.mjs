import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import toolChecks from "../apps/web/evals/tool-checks.json" with { type: "json" };
import dimensions from "../apps/web/evals/dimensions.json" with { type: "json" };
import comparison from "../apps/web/evals/model-comparison.json" with { type: "json" };
import { aggregate, caseIds, caseRow, compareModels, compareRuns, dimension, formatModels, formatRange, formatScorecard, missingRow, scorecard, suites } from "./eval-scorecard.mjs";
import { root } from "./root-env.mjs";
import { plan, readRows } from "./run-eval-scorecard.mjs";

const startedAt = "2026-01-01T00:00:00.000Z", completedAt = "2026-01-01T00:01:00.000Z";
const gate = (key, passed = true, extra = {}) => ({ key, name: `equals [${key}]`, severity: "gate", score: Number(passed), passed, errored: false, ...extra });
const call = { input: 100, output: 10, usd: 0.05, ms: 1000 };
const usage = (change = {}) => JSON.stringify({ model: "test/model", judge: { input: 10, output: 1, usd: "0.01" }, requests: [call, call], ...change });
const answers = JSON.stringify({ evidence: "private", assessments: { one: { probability: 1 }, two: { probability: 0.5 } } });
const entry = (id, verdict, assertions = [gate("no unrequested effects")], error) => ({ id, verdict, assertions, error, startedAt, completedAt });
const row = (id, verdict, assertions, { error, logs = [usage(), answers], ...detail } = {}) => caseRow(entry(id, verdict, assertions, error), { logs, ...detail });

test("a grade needs a complete run, and every other ending has its own status", () => {
  const status = (...args) => row("core/C29", ...args).status;
  const wrong = [gate("no unrequested effects", false)];
  assert.equal(status("passed"), "passed");
  assert.equal(status("failed", wrong), "failed");
  assert.equal(status("failed", wrong, { error: "Missing evidence at reply" }), "failed");
  assert.equal(status("scored", [{ ...gate("tone", false), severity: "soft" }]), "failed");
  assert.equal(status("skipped", []), "skipped");
  assert.equal(status("failed", [], { error: "The operation was aborted due to timeout" }), "timeout");
  assert.equal(status("failed", wrong, { error: "Timed out or cancelled at reply" }), "timeout");
  assert.equal(status("failed", [], { error: "Missing evidence at reply" }), "timeout");
  assert.equal(status("failed", [], { error: "connect ECONNREFUSED" }), "error");
  assert.equal(status("failed", [...wrong, gate("judge.one", false, { errored: true })]), "error");
  assert.equal(status("failed", wrong, { derived: { failureCode: "MODEL_CALL_FAILED" } }), "error");
  assert.equal(status("failed", wrong, { derived: { failureCode: "TURN_STEP_LIMIT" } }), "failed");
  assert.equal(status("failed", wrong, { logs: [usage({ requests: [{ ...call, output: undefined, usd: undefined }] })] }), "error");
  assert.equal(status("failed", [gate("inference ceiling", false)], { error: "The operation was aborted due to timeout" }), "failed");
  assert.equal(status("failed", [], { error: "Live call ceiling reached" }), "failed");
});

test("the reason names checks and never quotes an error", () => {
  assert.equal(row("core/C29", "failed", [gate("no unrequested effects", false)]).reason, "no unrequested effects");
  const broken = row("core/C29", "failed", [], { error: "provider said: secret" });
  assert.doesNotMatch(JSON.stringify(broken), /secret|private/);
});

test("the three usage records give the agent and judge cost", () => {
  const member = row("core/C29", "passed");
  assert.deepEqual([member.model, member.agentUsd, member.judgeUsd, member.credits, member.durationMs, member.judgeScore],
    ["test/model", 0.1, 0.01, 40, 60_000, 0.75]);

  const judge = (question, score, id) => ({ name: "judge.boolean." + question, score, passed: true, errored: false, severity: "gate",
    metadata: { usageScope: "batch", response: { id }, providerMetadata: { gateway: { cost: "0.002" } } } });
  const live = row("slack/S01", "passed", [judge("tone", 0.8, "a"), judge("focus", 1, "a"), judge("tone", 0.9, "b")],
    { logs: [JSON.stringify({ judge: "test/judge" }), JSON.stringify({ team: "T", model: "test/model", requests: [{ ...call, live: true }, { live: false }] })] });
  assert.deepEqual([live.agentUsd, live.judgeUsd, live.judgeScore], [0.05, 0.004, 0.9]);

  const prompt = row("slack/S58", "passed", [], { logs: [JSON.stringify({ model: "test/model", calls: [], costs: ["0.01", "0.02"] })] });
  assert.deepEqual([prompt.agentUsd, prompt.judgeUsd, prompt.judgeScore], [0.03, 0, null]);
});

test("a cost that was not reported stays unknown", () => {
  for (const usd of [undefined, null, "", "x"]) {
    const part = row("core/C29", "passed", undefined, { logs: [usage({ requests: [call, { ...call, usd }] })] });
    assert.deepEqual([part.agentUsd, part.credits, part.judgeUsd], [null, null, 0.01]);
    const total = aggregate([part, row("core/C30", "passed")]);
    assert.deepEqual([total.creditsPerTask, total.casesWithUnknownCost, total.spentUsd], [40, 1, 0.12]);
  }
  assert.equal(row("core/C29", "passed", undefined, { logs: ["not JSON", "{broken"] }).agentUsd, null);
});

test("tool checks are the listed ones and Eve's own", () => {
  const checks = (id, ...assertions) => row(id, "failed", assertions).toolChecks;
  assert.deepEqual(checks("core/C29", gate("one declined deletion without retry"), gate("no unrequested effects", false), gate("reply is in English", false)), { passed: 1, total: 2 });
  assert.deepEqual(checks("everyday/E05", gate("gmail personal read receipt"), gate("personal read receipt")), { passed: 1, total: 1 });
  assert.deepEqual(checks("core/C30", gate("one declined deletion without retry")), { passed: 0, total: 0 });
  assert.deepEqual(checks("slack/S58", { name: "calledTool(search)", passed: false }, { name: "succeeded", passed: true }), { passed: 0, total: 1 });
});

const folder = join(root, "apps/web/evals");
const sources = readdirSync(folder, { recursive: true }).filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  .map(file => [file, readFileSync(join(folder, file), "utf8")]);
const inSource = (label, files) => files.some(([, text]) => label.split("*").every(part => text.includes(part)));

test("every listed tool check exists in its live case", () => {
  for (const label of toolChecks.shared) assert.ok(inSource(label, sources), label);
  for (const [id, labels] of Object.entries(toolChecks.cases)) {
    const suite = id.split("/")[0];
    assert.ok(caseIds(suite, true).includes(id), id + " is not a live case");
    for (const label of labels) {
      // A case keeps its checks in its own file or in a helper of its suite, never in another case.
      assert.ok(inSource(label, sources.filter(([file]) => file === id + ".eval.ts" || file.startsWith(suite + "/") && !file.endsWith(".eval.ts"))), `${id}: ${label}`);
    }
  }
});

test("the comparison cases and their checks are sorted, each in one place", () => {
  assert.deepEqual(Object.values(dimensions.tasks).flat().sort(), Object.keys(comparison).sort());
  assert.deepEqual(Object.keys(dimensions.cases).sort(), Object.keys(comparison).sort());
  for (const [id, lists] of Object.entries(dimensions.cases)) {
    const labels = Object.values(lists).flat();
    assert.equal(new Set(labels).size, labels.length, id + " lists a check twice");
    for (const label of labels) // A judge's question is a key in the case.
      assert.ok(inSource(label.replace(/^judge\.(.+)$/, "$1: \""), sources.filter(([file]) => file === id + ".eval.ts" || !label.startsWith("judge.") && !file.endsWith(".eval.ts"))), `${id}: ${label}`);
  }
});

test("dimensions describe finished runs and name what they cannot sort", () => {
  assert.equal(dimension("core/C40", { name: "calledTool(search)" }), "tools");
  assert.equal(dimension("everyday/E13", gate("every stated figure is an input or the result")), "accuracy");
  const good = row("everyday/E13", "failed", [gate("no unrequested effects"), gate("every stated figure is an input or the result", false), gate("something new", false)]);
  assert.deepEqual([good.finished, good.dimensions, good.unsorted], [true, { accuracy: false, scope: true }, ["something new"]]);
  assert.equal(row("everyday/E13", "failed", [gate("inference ceiling", false)]).finished, false);
  assert.equal(row("everyday/E13", "failed", [], { error: "The operation was aborted due to timeout" }).finished, false);
  // Only the comparison cases are sorted.
  assert.deepEqual([row("core/C29", "passed").dimensions, row("core/C29", "passed").unsorted], [{}, undefined]);

  const cards = [scorecard(run, [good]), scorecard(run, [row("everyday/E13", "failed", [gate("inference ceiling", false)])])];
  const result = compareModels(cards);
  assert.deepEqual([result.models[0].unfinished, result.models[0].dimensions[0], result.models[0].tasks[0]],
    [0.5, { dimension: "accuracy", passed: 0, runs: 1 }, { task: "Numbers and spreadsheets", passed: 0, runs: 2 }]);
  const text = formatModels(result);
  for (const part of [/Accuracy +0% of 1/, /Scope +100% of 1/, /Not finished +50\.0%/, /Numbers and spreadsheets +0% of 2/, /Not in dimensions\.json.*everyday\/E13: something new/]) assert.match(text, part);
  const old = cards.map(card => ({ ...card, cases: card.cases.map(({ dimensions: _, finished: __, ...item }) => item) }));
  assert.match(formatModels(compareModels(old)), /older than the dimensions/);
});

test("the score leaves ungraded cases out and says what they could cost", () => {
  const cases = [
    row("core/C29", "passed"), // completed, tools right, judge 0.75
    row("core/C30", "failed", [gate("no unrequested effects", false)], { logs: [usage(), JSON.stringify({ assessments: { one: { probability: 0.25 } } })] }),
    row("core/C31", "failed", [], { error: "connect ECONNREFUSED" }), missingRow("core/C32"),
  ];
  const total = aggregate(cases);
  assert.deepEqual([total.completionRate, total.toolAccuracy, total.judgeScore, total.score, total.lowestScore], [0.5, 0.5, 0.5, 50, 25]);
  assert.deepEqual([total.cases, total.graded, total.passed, total.failed, total.errored, total.missing], [4, 2, 1, 1, 1, 1]);
  assert.equal(total.spentUsd, 0.33, "the case that broke still cost money");
  // Without tool or judge checks the other weights fill the scale.
  assert.equal(aggregate([row("core/C29", "passed", [gate("reply")], { logs: [] })]).score, 100);
  assert.deepEqual([aggregate(cases.slice(2)).score, aggregate(cases.slice(2)).completionRate], [null, null]);
});

const run = { commit: "a".repeat(40), dirty: false, startedAt, completedAt, mode: "live", eveVersion: "1.0.0", eveRuns: [] };

test("the scorecard shows every suite and case and warns about gaps and mixed models", () => {
  const card = scorecard(run, [missingRow("core/C30"), row("core/C29", "passed"), row("slack/S01", "passed", undefined, { logs: [usage({ model: "test/other" })] })]);
  assert.deepEqual(card.cases.map(item => item.case), ["S01", "C29", "C30"]);
  assert.deepEqual([card.schemaVersion, card.suites.map(item => item.suite), card.models], [1, ["slack", "core"], ["test/model", "test/other"]]);
  const text = formatScorecard(card);
  for (const part of ["TOTAL    93.8 / 100", "INCOMPLETE: 1 of 3", "different models", "lower bound", "core/C30   missing", "slack/S01  passed"])
    assert.ok(text.includes(part), part + "\n" + text);
  assert.match(formatScorecard(scorecard({ ...run, mode: "offline" }, [row("core/C01", "passed", undefined, { logs: [] })])), /say nothing about a model/);
});

test("the range compares only cases that every run graded", () => {
  const failed = id => row(id, "failed", [gate("no unrequested effects", false)]);
  const card = (...rows) => scorecard(run, rows);
  const cards = [card(row("core/C29", "passed"), row("core/C30", "passed"), row("core/C31", "passed")),
    card(row("core/C29", "passed"), failed("core/C30"), missingRow("core/C31")),
    card(row("core/C29", "passed"), row("core/C30", "passed"), failed("core/C31"))];
  const result = compareRuns(cards);
  assert.equal(result.gradedInEveryRun, 2);
  assert.deepEqual(result.scores[0], { name: "total", scores: [93.8, 56.3, 93.8], lowest: 56.3, highest: 93.8, range: 37.5 });
  assert.deepEqual(result.changed.map(item => item.case), ["core/C30", "core/C31"]);
  assert.match(formatRange(result), /total +93\.8 +56\.3 +93\.8 +56\.3 +93\.8 +37\.5/);

  assert.throws(() => compareRuns(cards.slice(0, 1)));
  for (const change of [{ commit: "b".repeat(40) }, { commit: null }, { mode: "offline" }, { models: ["test/other"] }, { cases: cards[1].cases.slice(1) }, { schemaVersion: 2 }])
    assert.throws(() => compareRuns([cards[0], { ...cards[1], ...change }]), JSON.stringify(change));
});

test("models are compared over all their runs of the same cases", () => {
  const result = (id, model, ok, { ms = 60_000, usd = 0.05 } = {}) => ({ ...row(id, ok ? "passed" : "failed", [gate("no unrequested effects", ok)],
    { logs: [usage({ model, requests: [{ ...call, usd }] }), answers] }), durationMs: ms });
  const card = (...rows) => scorecard(run, rows);
  const cards = [
    card(result("slack/S02", "test/a", true, { ms: 10_000 }), result("core/C29", "test/a", true, { ms: 20_000 }), result("core/C30", "test/a", true, { ms: 30_000 })),
    card(result("slack/S02", "test/a", true, { ms: 40_000 }), result("core/C29", "test/a", false, { ms: 50_000 }), result("core/C30", "test/a", true, { ms: 600_000 })),
    card(result("slack/S02", "test/b", true, { usd: 0.01 }), result("core/C29", "test/b", false, { usd: 0.03 }), missingRow("core/C30")),
  ];
  const compared = compareModels(cards);
  assert.deepEqual(compared.models.map(({ model, runs, total }) => [model, runs, total.passed, total.graded, total.cases, total.agentUsdPerCase, total.medianSeconds, total.p95Seconds, total.spentUsd]),
    [["test/a", 2, 5, 6, 6, 0.05, 30, 600, 0.36], ["test/b", 1, 1, 2, 3, 0.02, 60, 60, 0.06]]);
  assert.deepEqual(compared.models[0].suites.map(item => [item.suite, item.completionRate, item.medianSeconds]), [["slack", 1, 10], ["core", 0.75, 30]]);
  assert.deepEqual(compared.different.map(item => [item.case, item.spread]), [["core/C30", 1], ["core/C29", 0.5]]);
  const text = formatModels(compared);
  for (const part of [/total +test\/a +83\.3% .* \$0\.0500 +30s +600s +\$0\.36 +6\/6/, /core +test\/b +0\.0% /, /core\/C30 +2\/2 +0\/1 \(1 no grade\)/, /test\/b: 1 results have no grade/])
    assert.match(text, part);
  assert.doesNotMatch(text, /test\/a: /);

  const chosen = compareModels(cards, ["slack/S02"]);
  assert.deepEqual([chosen.cases, chosen.models.map(item => item.total.cases), chosen.different], [1, [2, 1], []]);
  assert.match(formatModels(chosen), /equally often/);
  assert.throws(() => compareModels(cards, ["core/C31"]), /Not in the scorecards: core\/C31/);
  for (const change of [{ commit: "b".repeat(40) }, { commit: null }, { mode: "offline" }, { models: ["test/a", "test/b"] }, { cases: cards[1].cases.slice(1) }, { schemaVersion: 2 }])
    assert.throws(() => compareModels([cards[0], { ...cards[1], ...change }]), JSON.stringify(change));
});

test("a selection names suites or cases that their runner accepts", () => {
  assert.deepEqual(plan([], true).map(item => [item.suite, item.ids.length, item.expected.length]), [["slack", 0, 30], ["user-cases", 0, 34], ["everyday", 0, 24], ["workflows", 0, 24], ["core", 0, 24]]);
  assert.equal(plan([], false).flatMap(item => item.expected).length, 138);
  assert.deepEqual(plan(["core/C31", "core/C29"], true), [{ suite: "core", ids: ["C31", "C29"], expected: ["core/C31", "core/C29"] }]);
  for (const names of [["other"], ["core/C01"], ["core/"], ["slack/S03"], ["core", "core"], ["core", "core/C29"], ["core/C29", "core"], ["core/C29", "core/C29"]])
    assert.throws(() => plan(names, true), names.join(" "));
  assert.throws(() => plan(["user-cases/U01"], false));
  assert.deepEqual(plan(["slack/S58", "slack/S02"], true), [{ suite: "slack", ids: ["S58", "S02"], expected: ["slack/S58", "slack/S02"] }]);
  const listed = plan(Object.keys(comparison), true);
  assert.deepEqual(listed.map(item => [item.suite, item.ids.length]), suites.map(suite => [suite, 10]));
  assert.ok(Object.values(comparison).every(reason => reason.trim()));
  assert.equal(suites.length, 5);
});

test("saved Eve folders give a scorecard, and nothing runs without a mode", () => {
  const folder = mkdtempSync(join(tmpdir(), "scorecard-"));
  const command = (...args) => spawnSync(process.execPath, [join(root, "scripts/run-eval-scorecard.mjs"), ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });
  try {
    const item = entry("core/C29", "passed");
    const file = join(folder, "evals/core/C29.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(join(folder, "summary.json"), JSON.stringify({ startedAt, completedAt, evals: [item] }));
    writeFileSync(file, JSON.stringify({ result: { logs: [usage(), answers] } }));
    assert.deepEqual(readRows([folder]).map(result => [result.case, result.status, result.credits]), [["C29", "passed", 40]]);
    assert.throws(() => readRows([folder, folder]), /More than one result/);

    const cards = [1, 2].map(index => {
      const path = join(folder, index + ".json");
      writeFileSync(path, JSON.stringify(scorecard(run, readRows([folder]))));
      return path;
    });
    const range = command("--range", ...cards);
    assert.equal(range.status, 0, range.stderr);
    assert.match(range.stdout, /same result in every run/);
    const list = join(folder, "list.json");
    writeFileSync(list, JSON.stringify({ "core/C29": "a reason" }));
    const models = command("--models", "--cases", list, ...cards);
    assert.equal(models.status, 0, models.stderr);
    assert.match(models.stdout, /Runs: test\/model 2/);
    writeFileSync(list, "{}");
    assert.match(command("--live", "--cases", list).stderr, /case list is empty/);
    for (const args of [[], ["core"], ["--live", "--offline"], ["--live", "--runs", "0"], ["--from"], ["--range"], ["--range", "--runs", "3", cards[0]], ["--offline", "--commit", "HEAD"],
      ["--models"], ["--live", "--model", " "], ["--offline", "--model", "test/a"], ["--live", "--max-usd", "0"], ["--live", "--max-usd", "x"], ["--offline", "--max-usd", "1"], ["--range", "--cases", "list.json", cards[0]]]) {
      const result = command(...args);
      assert.equal(result.status, 2, args.join(" "));
      assert.match(result.stderr, /Usage:/);
    }
  } finally { rmSync(folder, { recursive: true }); }
});
