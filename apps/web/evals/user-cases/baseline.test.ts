import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { groups, lanes, scenarios, schemaVersion } from "./baseline.json";

test("the user case manifest and discovered files each cover U01 through U57 exactly once", async () => {
  assert.equal(schemaVersion, 1);
  const ids = Array.from({ length: 57 }, (_, i) => "U" + String(i + 1).padStart(2, "0"));
  const files = readdirSync(new URL(".", import.meta.url)).filter(file => file.endsWith(".eval.ts"));
  assert.deepEqual(files.sort(), ids.map(id => id + ".eval.ts"));
  assert.deepEqual(scenarios.map(s => s.id), ids);
  for (const { id, mode, group } of scenarios) {
    const { default: definition } = await import(`./${id}.eval.ts`);
    const tags = mode === "live" ? ["user-cases-live"] : ["user-cases-protocol", "user-cases-" + group];
    assert.deepEqual([...(definition.tags ?? [])].sort(), tags.sort(), id);
  }
});

test("category boundaries, lane totals and group floors match every recorded case", () => {
  const totals = (cases: typeof scenarios) => ({
    total: cases.length,
    deterministic: cases.reduce((sum, c) => sum + c.deterministic, 0),
    semantic: cases.reduce((sum, c) => sum + c.semantic, 0),
  });
  for (const [index, s] of scenarios.entries()) {
    assert.equal(s.category, 1 + [7, 14, 20, 26, 32, 38, 44, 51].filter(end => index >= end).length, s.id);
    assert.equal(s.verdict, "passed", s.id);
    assert.ok(Number.isInteger(s.deterministic) && s.deterministic > 0, s.id);
    assert.ok(Number.isInteger(s.semantic) && (s.mode === "live" ? s.semantic > 0 : s.semantic === 0), s.id);
    assert.equal(s.mode, s.group === "live" ? "live" : "protocol");
  }
  assert.deepEqual(Object.keys(groups).sort(), ["core", "credit", "live"]);
  assert.deepEqual(Object.keys(lanes).sort(), ["live", "protocol"]);
  for (const [name, limits] of Object.entries(groups)) {
    assert.deepEqual(totals(scenarios.filter(s => s.group === name)), limits, name);
  }
  for (const [mode, limits] of Object.entries(lanes)) {
    assert.deepEqual(totals(scenarios.filter(s => s.mode === mode)), limits, mode);
  }
  assert.equal(groups.core.total + groups.credit.total, lanes.protocol.total);
  assert.deepEqual(groups.live, lanes.live);
});
