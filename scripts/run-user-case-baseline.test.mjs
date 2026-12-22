import assert from "node:assert/strict";
import { test } from "node:test";
import baseline from "../apps/web/evals/user-cases/baseline.json" with { type: "json" };
import { checkResults } from "./run-user-case-baseline.mjs";

function fixture(group) {
  const rows = baseline.scenarios.filter(s => s.group === group).map(s => ({
    id: "user-cases/" + s.id, verdict: "passed", failures: [],
    deterministic: { passed: s.deterministic, total: s.deterministic },
    semantic: { passed: s.semantic, total: s.semantic },
  }));
  const summary = { totalEvals: rows.length, passed: rows.length, failed: 0, errored: 0, skipped: 0 };
  return { rows, summary };
}

test("strict user case runs reject duplicates, errors, skips and per-case gate loss", () => {
  for (const group of Object.keys(baseline.groups)) {
    const { rows, summary } = fixture(group);
    assert.deepEqual(checkResults(group, summary, rows), []);
    assert.ok(checkResults(group, summary, [rows[1], ...rows.slice(1)]).length);
    for (const key of ["failed", "errored", "skipped"]) {
      assert.ok(checkResults(group, { ...summary, [key]: 1 }, rows).length);
    }
    for (const kind of group === "live" ? ["semantic", "deterministic"] : ["deterministic"]) {
      const changed = structuredClone(rows);
      for (const field of ["passed", "total"]) {
        changed[0][kind][field]--;
        changed[1][kind][field]++;
      }
      assert.ok(checkResults(group, summary, changed).length);
    }
    rows[0].failures.push({ name: "failed gate" });
    assert.ok(checkResults(group, summary, rows).length);
  }
});

test("a targeted live run still checks the selected case and its semantic gates", () => {
  const { rows } = fixture("live");
  const summary = { totalEvals: 1, passed: 1, failed: 0, errored: 0, skipped: 0 };
  const selected = [rows[0].id.split("/")[1]];
  assert.deepEqual(checkResults("live", summary, [rows[0]], selected), []);
  assert.ok(checkResults("live", summary, [rows[1]], selected).length);
  rows[0].semantic = { passed: 0, total: 0 };
  assert.ok(checkResults("live", summary, [rows[0]], selected).length);
});
