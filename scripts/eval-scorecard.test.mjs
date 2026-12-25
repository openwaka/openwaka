import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import toolChecks from "../apps/web/evals/tool-checks.json" with { type: "json" };
import { aggregate, caseIds, caseRow, compareRuns, formatRange, formatScorecard, missingRow, scorecard, suites } from "./eval-scorecard.mjs";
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

test("every listed tool check exists in its live case", () => {
  const folder = join(root, "apps/web/evals");
  const sources = readdirSync(folder, { recursive: true }).filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map(file => [file, readFileSync(join(folder, file), "utf8")]);
  const inSource = (label, files) => files.some(([, text]) => label.split("*").every(part => text.includes(part)));
  for (const label of toolChecks.shared) assert.ok(inSource(label, sources), label);
  for (const [id, labels] of Object.entries(toolChecks.cases)) {
    const suite = id.split("/")[0];
    assert.ok(caseIds(suite, true).includes(id), id + " is not a live case");
    for (const label of labels) {
      assert.ok(label.split("*").length <= 2, label);
      // A case keeps its checks in its own file or in a helper of its suite, never in another case.
      assert.ok(inSource(label, sources.filter(([file]) => file === id + ".eval.ts" || file.startsWith(suite + "/") && !file.endsWith(".eval.ts"))), `${id}: ${label}`);
    }
  }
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

test("a selection names suites or cases that their runner accepts", () => {
  assert.deepEqual(plan([], true).map(item => [item.suite, item.ids.length, item.expected.length]), [["slack", 0, 32], ["user-cases", 0, 32], ["everyday", 0, 24], ["workflows", 0, 24], ["core", 0, 24]]);
  assert.equal(plan([], false).flatMap(item => item.expected).length, 133);
  assert.deepEqual(plan(["core/C31", "core/C29"], true), [{ suite: "core", ids: ["C31", "C29"], expected: ["core/C31", "core/C29"] }]);
  for (const names of [["other"], ["core/C01"], ["core/"], ["slack/S01"], ["core", "core"], ["core", "core/C29"], ["core/C29", "core"], ["core/C29", "core/C29"]])
    assert.throws(() => plan(names, true), names.join(" "));
  assert.throws(() => plan(["user-cases/U01"], false));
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
    for (const args of [[], ["core"], ["--live", "--offline"], ["--live", "--runs", "0"], ["--from"], ["--range"], ["--range", "--runs", "3", cards[0]], ["--offline", "--commit", "HEAD"]]) {
      const result = command(...args);
      assert.equal(result.status, 2, args.join(" "));
      assert.match(result.stderr, /Usage:/);
    }
  } finally { rmSync(folder, { recursive: true }); }
});
