import assert from "node:assert/strict";
import { test } from "node:test";
import baseline from "../apps/web/evals/core/baseline.json" with { type: "json" };
import { passingSummary, start } from "./eval-baseline-fixture.mjs";
import { baselineRunner } from "./eval-baseline-runner.mjs";
import { plan, partition, checkResults, inference, childIssues, freshRun } from "./run-core-baseline.mjs";

const summary = (group, ids) => passingSummary(baseline, "core", group, ids);
const proof = (overrides = {}) => JSON.stringify({ core: { external: 0, liveModels: 0, transcriptions: 0, ...overrides } });
const offline = () => [proof()];

test("one virgin deployment and two shared databases cover the protocol lane exactly once", () => {
  const runs = partition(plan([]));
  assert.deepEqual(runs.map(r => [r.group, r.ids.length]), [["core", 20], ["core", 1], ["credit", 0]]);
  assert.deepEqual(runs[1].ids, ["C10"]);
  const all = runs.flatMap(({ group, ids }) => {
    const { issues, rows } = checkResults(group, summary(group, ids), ids, offline, start);
    assert.deepEqual(issues, []);
    return rows;
  });
  assert.deepEqual(all.map(r => r.id).sort(), baseline.scenarios.map(s => "core/" + s.id));
  assert.equal(all.reduce((sum, row) => sum + row.passedGates, 0), baseline.lanes.protocol.deterministic);
  assert.ok(all.every(r => !r.semantic && !r.metrics.agentCalls && !r.metrics.judgeCalls && !r.metrics.costUsd));
});

test("filters never expand C10 or run an empty slice as the full suite", () => {
  const alone = { group: "core", ids: ["C10"] };
  assert.deepEqual(partition(plan(["C10"])), [alone]);
  assert.deepEqual(partition(plan(["C02", "C26", "C10", "C01", "C08"])), [
    { group: "core", ids: ["C26", "C08"] }, alone, { group: "credit", ids: ["C02", "C01"] },
  ]);
  assert.deepEqual(partition(plan(["C05"])), [{ group: "credit", ids: ["C05"] }]);
  for (const args of [["C10", "C10"], ["C01", "W01"], ["C1"], ["C27"], ["--live", "C10"], ["--live"], ["--skip"]])
    assert.throws(() => plan(args));
  assert.throws(() => freshRun(new Set(["stale"]), ["stale"]));
  assert.throws(() => freshRun(new Set(), ["one", "two"]));
  assert.deepEqual(childIssues({ status: 1, stdout: "", stderr: "cleanup failed" }), ["Eve exit 1", "cleanup failed"]);
});

test("a missing slice, stale run, wrong group or shifted gate invalidates the evidence", () => {
  for (const mutate of [
    s => s.evals.pop(), s => s.evals[1] = s.evals[0], s => s.evals[0].id = "core/C10",
    s => s.evals[0].id = "core/C02", s => s.evals[0].id = "workflows/W01", s => s.skipped++, s => s.errored++,
    s => s.startedAt = new Date(start - 1).toISOString(), s => s.target.kind = "remote",
    s => s.evals[0].error = "timeout", s => s.evals[0].verdict = "failed",
    s => s.evals[1].assertions.push(s.evals[0].assertions.pop()), s => s.evals[0].assertions[0].threshold = 0,
    s => s.evals[0].assertions[0].score = 0, s => s.evals[0].assertions[0].errored = true,
  ]) {
    const ids = ["C08", "C20"], input = summary("core", ids);
    mutate(input);
    assert.ok(checkResults("core", input, ids, offline, start).issues.length, String(mutate));
  }
  assert.ok(checkResults("core", summary("core"), ["C10"], offline, start).issues.length);
  assert.ok(checkResults("core", summary("core", ["C10"]), ["C10"], () => [], start).issues.length);
});

test("one offline receipt without any additional caller or judge", () => {
  for (const logs of [[], [proof(), proof()], [proof({ external: 1 })], [proof({ liveModels: 1 })], [proof({ transcriptions: 1 })],
    ...["model", "judge", "requests", "assessments", "evidence"].map(key => [proof(), JSON.stringify({ [key]: {} })])])
    assert.throws(() => inference(logs, false));
});

test("synthetic live evidence rejects an unknown model, an unpriced child or an open interaction", () => {
  const gates = { sample: ["judge.choice", "no outstanding interactions"] };
  const fixture = { groups: { live: { total: 1 } }, gates,
    scenarios: [{ id: "sample", group: "live", verdict: "passed", deterministic: 1, semantic: 1 }] };
  const runner = baselineRunner({ suite: "core", baseline: fixture });
  const receipt = { input: 5, output: 2, ms: 4, usd: 0.01 };
  const run = (change, open = false) => {
    const input = passingSummary(fixture, "core", "live");
    if (open) Object.assign(input.evals[0].assertions[1], { passed: false, score: 0 });
    return runner.checkResults("live", input, [], () => [
      JSON.stringify({ localAudio: 0, toolNames: [], sourceDigest: "a".repeat(64) }),
      JSON.stringify({ model: "anthropic/claude-sonnet-5.5", judge: receipt, requests: [receipt, receipt], ...change }),
      JSON.stringify({ evidence: "sample", assessments: { choice: { probability: 0.95 } } }),
    ], start).issues;
  };
  assert.deepEqual(run({}), []);
  assert.ok(run({ model: "unknown" }).length);
  assert.ok(run({ requests: [receipt, { ...receipt, usd: undefined }] }).length);
  assert.ok(run({}, true).length);
});
