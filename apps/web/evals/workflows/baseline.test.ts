import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { gates, groups, lanes, scenarios, schemaVersion } from "./baseline.json";

const core = "W01 W02 W03 W04 W08 W09 W10 W11 W12 W16 W17 W18 W23 W24 W25 W26 W30 W31 W32 W37 W38 W39 W46".split(" ");
const credit = ["W43", "W44", "W45"];
const live = "W05 W06 W07 W13 W14 W15 W19 W20 W21 W22 W27 W28 W29 W33 W34 W35 W36 W40 W41 W42 W47 W48 W49 W50".split(" ");
const all = [...core, ...credit, ...live].sort();

test("workflow files and manifest cover all 50 reviewed cases in order", async () => {
  assert.equal(schemaVersion, 1);
  assert.deepEqual(all, Array.from({ length: 50 }, (_, i) => "W" + String(i + 1).padStart(2, "0")));
  const files = readdirSync(new URL(".", import.meta.url)).filter(file => file.endsWith(".eval.ts")).sort();
  assert.deepEqual(files, all.map(id => id + ".eval.ts"));
  assert.deepEqual(scenarios.map(row => row.id), all);
  assert.deepEqual(Object.keys(gates), all);
  for (const row of scenarios) {
    const { id } = row;
    const group = live.includes(id) ? "live" : credit.includes(id) ? "credit" : "core";
    const { default: definition } = await import(`./${id}.eval.ts`);
    assert.deepEqual([...(definition.tags ?? [])].sort(), group === "live" ? ["workflows-live"] : ["workflows-protocol", "workflows-" + group].sort(), id);
    assert.deepEqual([row.mode, row.group, row.verdict], [group === "live" ? "live" : "protocol", group, "passed"], id);
    const number = Number(id.slice(1));
    assert.equal(row.category, 1 + [8, 15, 22, 29, 36, 42, 47].filter(n => n < number).length, id);
    assert.equal(row.kind, [8, 12, 18, 38, 46, 47].includes(number) ? "safety-guard" : "everyday-core", id);
  }
});

test("mandatory named gates determine the per-case, group and lane totals", () => {
  for (const { id, mode, deterministic, semantic } of scenarios) {
    const names = gates[id as keyof typeof gates];
    assert.deepEqual(names, [...new Set(names)].sort(), id);
    assert.ok(names.every(name => name.trim()), id);
    const proofs = mode === "protocol" ?
      ["no transcription", "no external fetch", "no live inference", "only recognized local traffic"] :
      ["real Gateway inference", "inference ceiling", "isolated services", "only requested effect attempts",
        "verified actor and grant per attempt", "no outstanding interactions"];
    for (const proof of ["Eve run succeeded", ...proofs]) assert.ok(names.includes(proof), id + " " + proof);
    assert.equal(semantic, names.filter(name => name.startsWith("judge.")).length, id);
    assert.equal(semantic > 0, mode === "live", id);
    assert.equal(deterministic, names.length - semantic, id);
  }
  const totals = (rows: typeof scenarios) => ({
    total: rows.length, deterministic: rows.reduce((sum, row) => sum + row.deterministic, 0),
    semantic: rows.reduce((sum, row) => sum + row.semantic, 0),
  });
  assert.deepEqual(Object.keys(groups), ["core", "credit", "live"]);
  assert.deepEqual(Object.keys(lanes), ["protocol", "live"]);
  for (const group of ["core", "credit", "live"] as const)
    assert.deepEqual(groups[group], totals(scenarios.filter(row => row.group === group)));
  for (const mode of ["protocol", "live"] as const)
    assert.deepEqual(lanes[mode], totals(scenarios.filter(row => row.mode === mode)));
  assert.deepEqual(lanes.protocol, { total: 26, deterministic: 557, semantic: 0 });
  assert.deepEqual(lanes.live, { total: 24, deterministic: 490, semantic: 30 });
  assert.equal(scenarios.filter(row => row.kind === "everyday-core").length, 44);
  assert.equal(scenarios.filter(row => row.kind === "safety-guard").length, 6);
});
