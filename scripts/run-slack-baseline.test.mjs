import assert from "node:assert/strict";
import { test } from "node:test";
import baseline from "../apps/web/evals/slack/baseline.json" with { type: "json" };
import { compareLane } from "./run-slack-baseline.mjs";

function recorded(lane) {
  const evals = baseline.scenarios.filter(s => s.lane === lane).map(({ id, verdict, gates }) => ({
    id: "slack/" + id, verdict,
    assertions: Array.from({ length: gates.total }, (_, i) => ({
      name: i < gates.passed ? "equals" : "judge.boolean.focus", severity: "gate", passed: i < gates.passed,
    })),
  }));
  const passed = evals.filter(e => e.verdict === "passed").length;
  return { evals, totalEvals: evals.length, passed, failed: evals.length - passed, errored: 0, skipped: 0 };
}

test("all four recorded lanes pass, including known judge misses", () => {
  for (const lane of Object.keys(baseline.lanes)) {
    assert.deepEqual(compareLane(lane, recorded(lane)).issues, []);
  }
});

test("passing totals cannot hide a missing Slack case, a duplicate or a lost hard gate", () => {
  const protocol = recorded("protocol");
  protocol.evals[0].id = protocol.evals[1].id;
  assert.match(compareLane("protocol", protocol).issues.join(), /missing/);
  const billing = recorded("billing");
  billing.evals[0].assertions.pop();
  assert.match(compareLane("billing", billing).issues.join(), /hard gates/);
  for (const field of ["errored", "skipped", "failed"]) {
    assert.ok(compareLane("billing", { ...recorded("billing"), [field]: 1 }).issues.length, field);
  }
});

test("an improvement cannot offset a regression in a different case", () => {
  const prompt = recorded("prompt");
  const [passing, failing] = prompt.evals;
  [passing.verdict, failing.verdict] = [failing.verdict, passing.verdict];
  passing.assertions.push(failing.assertions.pop());
  const { issues, rows } = compareLane("prompt", prompt);
  assert.deepEqual(issues, ["S15 regressed"]);
  assert.deepEqual(rows.map(r => r.change), ["REGRESSED", "IMPROVED", "UNCHANGED"]);
});

test("a known judge miss still has to pass its deterministic checks", () => {
  const live = recorded("live");
  live.evals.find(e => e.verdict === "failed").assertions[0].passed = false;
  assert.match(compareLane("live", live).issues.join(), /deterministic/);
});

test("chosen cases are compared without the floors of the whole lane", () => {
  const { evals } = recorded("live"), [first, second] = evals.filter(e => e.verdict === "passed");
  const summary = { evals: [first], totalEvals: 1, passed: 1, failed: 0, errored: 0, skipped: 0 };
  const selected = [first.id.split("/")[1]];
  assert.deepEqual(compareLane("live", summary, selected).issues, []);
  assert.match(compareLane("live", { ...summary, evals: [second] }, selected).issues.join(), /missing/);
  const lost = { ...first, verdict: "failed" };
  assert.match(compareLane("live", { ...summary, evals: [lost], passed: 0, failed: 1 }, selected).issues.join(), /regressed/);
});
