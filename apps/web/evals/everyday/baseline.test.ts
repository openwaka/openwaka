import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { groups, lanes, scenarios, schemaVersion } from "./baseline.json";

test("the everyday manifest and discovered files each cover E01 through E52 and E55 exactly once", async () => {
  assert.equal(schemaVersion, 1);
  const ids = [...Array.from({ length: 52 }, (_, i) => "E" + String(i + 1).padStart(2, "0")), "E55"];
  const files = readdirSync(new URL(".", import.meta.url)).filter(file => file.endsWith(".eval.ts"));
  assert.deepEqual(files.sort(), ids.map(id => id + ".eval.ts"));
  assert.deepEqual(scenarios.map(s => s.id), ids);
  for (const { id, mode, group } of scenarios) {
    const { default: definition } = await import(`./${id}.eval.ts`);
    const tags = mode === "live" ? ["everyday-live"] : ["everyday-protocol", "everyday-" + group];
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
    assert.equal(s.category, 1 + [8, 15, 22, 28, 34, 40, 46, 50].filter(end => index >= end).length, s.id);
    const n = index + 1;
    assert.equal(s.kind, [8, 12, 28, 37, 46, 51, 52].includes(n) ? "safety-guard" : "everyday-core", s.id);
    const live = [5, 6, 7, 8, 13, 14, 15, 19, 20, 21, 22, 26, 27, 28, 32, 33, 34, 38, 39, 40, 45, 48, 49, 50];
    assert.equal(s.group, live.includes(n) ? "live" : [12, 42, 43].includes(n) ? "credit" : "core", s.id);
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
  assert.deepEqual(lanes.protocol, { total: 29, deterministic: 936, semantic: 0 });
  assert.deepEqual(groups.live, lanes.live);
});
