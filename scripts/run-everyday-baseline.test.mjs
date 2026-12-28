import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import baseline from "../apps/web/evals/everyday/baseline.json" with { type: "json" };
import { evalModel } from "./eval-model.mjs";
import { plan, freshRun, childIssues, inference, checkResults } from "./run-everyday-baseline.mjs";
import { checkCeiling } from "./e2e/fake-everyday.mjs";

const floors = Object.fromEntries(baseline.scenarios.filter(s => s.mode === "protocol").map(s => [s.id, s.deterministic]));
const core = "E01 E02 E03 E04 E09 E10 E11 E16 E17 E18 E23 E24 E25 E29 E30 E31 E35 E36 E37 E41 E44 E46 E47 E51 E52 E53 E54 E55 E56".split(" ");
const credit = ["E12", "E42", "E43"];
const offline = () => [JSON.stringify({ everyday: { external: 0, liveModels: 0, transcriptions: 0 } })];

test("measured protocol floors cover exactly the two discovered offline groups", () => {
  const folder = new URL("../apps/web/evals/everyday/", import.meta.url);
  const cases = readdirSync(folder).filter(file => file.endsWith(".eval.ts")).flatMap(file => {
    const source = readFileSync(new URL(file, folder), "utf8");
    if (!source.includes('"everyday-protocol"')) return [];
    const id = file.slice(0, -8);
    assert.ok(source.includes('"everyday-protocol", "everyday-' + (credit.includes(id) ? "credit" : "core") + '"'));
    assert.ok(Number.isInteger(floors[id]) && floors[id] > 0);
    return [id];
  });
  assert.deepEqual(Object.keys(floors), [...core, ...credit].sort());
  assert.deepEqual(cases.sort(), Object.keys(floors));
});

test("only explicit live selections enter the live lane", () => {
  assert.deepEqual(plan([]), [{ group: "core", ids: [] }, { group: "credit", ids: [] }]);
  assert.deepEqual(plan(["E42", "E02", "E43"]), [{ group: "core", ids: ["E02"] }, { group: "credit", ids: ["E42", "E43"] }]);
  assert.deepEqual(plan(["E12"]), [{ group: "credit", ids: ["E12"] }]);
  const pilot = ["E05", "E19", "E08"];
  assert.deepEqual(plan(["--live", ...pilot]), [{ group: "live", ids: pilot }]);
  assert.deepEqual(plan(["--live"]), [{ group: "live", ids: [] }]);
  for (const flags of [["--other"], ["E00"], ["E57"], ["E1"], ["E01", "E01"], ["E01", "E05"], ["--live", "E01"],
    ["--live", "E08", "E08"], ["--allow-prefix-failures"]]) assert.throws(() => plan(flags));
});

test("only one fresh run is accepted and teardown failures are independent from strict exits", () => {
  const before = new Set(["old"]);
  assert.equal(freshRun(before, ["old", "new"]), "new");
  for (const after of [[], ["old"], ["a", "b"]]) assert.throws(() => freshRun(before, after));
  const run = { status: 0, stderr: "", stdout: "" };
  assert.deepEqual(childIssues(run), []);
  assert.deepEqual(childIssues({ ...run, status: 1 }), ["Eve exit 1"]);
  assert.deepEqual(childIssues({ ...run, stderr: "Eval cleanup failed" }), ["cleanup failed"]);
  assert.equal(childIssues({ ...run, status: null, signal: "SIGTERM", stdout: "Teardown failed" }).length, 2);
});

function fixture(ids) {
  const evals = ids.map(id => ({ id: "everyday/" + id, verdict: "passed", startedAt: "2026-01-01T00:00:00Z",
    completedAt: "2026-01-01T00:00:01Z", assertions: Array.from({ length: floors[id] }, (_, i) =>
      ({ name: "assertion " + i, passed: true, severity: "gate" })) }));
  return { totalEvals: ids.length, passed: ids.length, failed: 0, errored: 0, skipped: 0, evals };
}

test("no ID swaps, duplicates, missing rows, skips or errors can hide behind green totals", () => {
  for (const [group, ids] of [["core", core], ["credit", credit]]) {
    const verify = summary => checkResults(group, summary, [], offline).issues;
    const summary = fixture(ids);
    assert.deepEqual(verify(summary), []);
    for (const key of ["skipped", "failed", "errored"]) assert.ok(verify({ ...summary, [key]: 1 }).length);
    assert.ok(verify({ ...summary, evals: summary.evals.slice(1) }).length);
    for (const change of [{ id: "everyday/E08" }, { id: summary.evals[1].id }, { verdict: "skipped" }, { error: "setup" },
      { completedAt: "2025-03-01T00:00:00Z" }, { startedAt: "invalid" }]) {
      const edited = structuredClone(summary);
      Object.assign(edited.evals[0], change);
      assert.ok(verify(edited).length);
    }
    const [a, b] = summary.evals;
    const removed = a.assertions.pop();
    assert.ok(verify(summary).includes("below group deterministic floor"));
    b.assertions.push(removed);
    assert.ok(verify(summary).includes(a.id));
  }
});

test("subsets require exact IDs, real gates and zero traffic even when Eve reports success", () => {
  const summary = fixture(["E02"]), [row] = summary.evals;
  const verify = (logs = offline) => checkResults("core", summary, ["E02"], logs);
  assert.deepEqual(verify().issues, []);
  assert.ok(checkResults("core", summary, ["E01"], offline).issues.length);
  assert.ok(checkResults("core", summary, [], offline).issues.length);
  assert.ok(verify(() => []).issues.length);
  const [first] = row.assertions;
  for (const change of [{ passed: false }, { severity: "metric" }, { name: "judge.fake" }, { key: "judge.fake" }]) {
    row.assertions[0] = { ...first, ...change };
    assert.ok(verify().issues.length);
  }
  row.assertions[0] = first;
  row.assertions.push({ severity: "metric", errored: true });
  assert.ok(verify().issues.length);
  row.assertions.pop();
  first.passed = false;
  assert.deepEqual(verify().rows[0].failures, [first.name]);
});

test("protocol requires a single zero-traffic record with no model or judge", () => {
  assert.deepEqual(inference(offline(), false), { agentCalls: 0, judgeCalls: 0, costUsd: 0, external: 0 });
  for (const logs of [[], [...offline(), ...offline()], ['{"model":"unexpected"}'], ['{"everyday":{}}']])
    assert.throws(() => inference(logs, false));
  for (const key of ["external", "liveModels", "transcriptions"]) {
    const record = JSON.parse(offline()[0]);
    record.everyday[key] = 1;
    assert.throws(() => inference([JSON.stringify(record)], false));
  }
});

test("refused agent attempts cannot consume the judge slot or contaminate the next case", () => {
  const counters = { liveModels: 10, tracked: 10, blocked: 0 };
  const f = { requests: Array(10), setup: { userCases: { counters } } };
  function attempt() {
    counters.liveModels++;
    checkCeiling(f);
    counters.tracked++;
    f.requests.push({});
  }
  attempt();
  assert.throws(attempt, /ceiling/);
  assert.equal(f.limited, true);
  assert.equal(f.requests.length, 11);
  assert.equal(counters.blocked, 1);
  f.requests = [];
  attempt();
  assert.equal(counters.liveModels - counters.blocked, counters.tracked);
});

test("live accounting requires 1–11 measured requests, one judge and complete costs", () => {
  const call = { input: 12, output: 2, usd: "0.01", ms: 200 };
  const usage = { model: "dev", requests: [call], judge: { ...call, usd: 0.02 } };
  const verify = extra => inference([JSON.stringify({ ...usage, ...extra })], true);
  assert.deepEqual(verify({}), { model: "dev", agentCalls: 1, judgeCalls: 1, costUsd: 0.03 });
  assert.equal(verify({ requests: Array(11).fill(call) }).agentCalls, 11);
  assert.throws(() => verify({ requests: [call, { ms: 123 }, call] }), /Incomplete/);
  for (const change of [{ judge: undefined }, { judge: [call, call] }, { requests: [] }, { requests: Array(12).fill(call) },
    { judge: { ...call, usd: null } }, { judge: { ...call, input: 0 } }, { model: "" }])
    assert.throws(() => verify(change));
  for (const field of [{ usd: "" }, { usd: -1 }, { usd: "NaN" }, { input: undefined }, { output: 0 }, { ms: -1 }])
    assert.throws(() => verify({ requests: [{ ...call, ...field }] }));
});

test("live subsets require complete assessment evidence matching the gate names and the 0.90 cutoff", () => {
  const scenario = baseline.scenarios.find(s => s.id === "E08");
  const summary = fixture(["E08"]);
  const [row] = summary.evals;
  const judges = ["setup", "unsupported"].map(name => ({
    key: "judge." + name, name: "equals [judge." + name + "]", severity: "gate", passed: true,
  }));
  row.assertions = [...Array.from({ length: scenario.deterministic }, (_, i) =>
    ({ name: "check " + i, passed: true, severity: "gate" })), ...judges];
  const call = { usd: "0.010002", input: 15, output: 20, ms: 80 };
  const usage = JSON.stringify({ model: evalModel(), requests: [call], judge: call });
  const batch = (score = 0.90) => JSON.stringify({ evidence: "reply", assessments: {
    setup: { probability: score }, unsupported: { probability: 1 },
  } });
  const verify = logs => checkResults("live", summary, ["E08"], () => logs);
  assert.deepEqual(verify([usage, batch()]).issues, []);
  for (const logs of [[usage], [batch()], [usage, batch(), batch()], [usage, batch(0.89)],
    [usage, batch(1.1)], [usage, batch().replace("setup", "unknown")], [usage, batch(), usage]])
    assert.ok(verify(logs).issues.length);
  judges[0].passed = false;
  const failed = verify([usage, batch(0.89)]);
  assert.ok(failed.issues.length);
  assert.equal(failed.rows[0].scores.setup, 0.89);
  assert.equal(failed.rows[0].metrics.costUsd, 0.020004);
  judges[0].passed = true;
  row.assertions.shift();
  assert.ok(verify([usage, batch()]).issues.length);
});
