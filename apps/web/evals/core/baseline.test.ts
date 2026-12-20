import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDefinitions, checkGates } from "../shared/baseline";
import manifest from "./baseline.json";
import { serialOutcomes } from "./races";

test("core files and tags cover the 26 reviewed protocol scenarios", async () => {
  const all = Array.from({ length: 26 }, (_, i) => "C" + String(i + 1).padStart(2, "0"));
  const categories = [1,1,1,1,1, 2,2,2,2,2, 3,3,3, 4,4,4, 2,2,2, 5,5, 6, 7,7, 8, 9];
  await checkDefinitions(manifest, "core", {
    all, credit: all.slice(0, 5), live: [], guards: [7, 8, 11, 16, 17, 20, 25],
    category: number => categories[number - 1],
  });
  assert.equal(manifest.scenarios.filter(s => s.kind === "everyday-core").length, 19);
  assert.equal(manifest.scenarios.filter(s => s.kind === "safety-guard").length, 7);
});

test("named protocol gates reconcile to the reviewed groups", () => {
  checkGates(manifest, false);
  assert.deepEqual(manifest.groups.core, { total: 21, deterministic: 343, semantic: 0 });
  assert.deepEqual(manifest.groups.credit, { total: 5, deterministic: 91, semantic: 0 });
  assert.deepEqual(manifest.lanes.protocol, { total: 26, deterministic: 434, semantic: 0 });
});

test("both serial orders of every pair of admin losses retain the correct administrator", () => {
  const operations = ["self-demote", "cross-demote", "remove", "leave"] as const;
  for (const first of operations) for (const second of operations) {
    for (const [winner, outcome] of serialOutcomes(first, second).entries()) {
      const op = [first, second][winner];
      const survivor = op === "cross-demote" || op === "remove" ? winner : 1 - winner;
      assert.deepEqual(outcome.accepted, [winner === 0, winner === 1]);
      assert.equal(outcome.roles[survivor], "admin");
      assert.equal(outcome.roles[1 - survivor], op === "leave" || op === "remove" ? "absent" : "member");
    }
  }
});
