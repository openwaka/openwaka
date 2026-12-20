import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
function job(name) {
  const section = workflow.split("\n  " + name + ":\n")[1];
  assert.ok(section, "Missing job " + name);
  return section.split(/\n  [\w-]+:\n/)[0];
}

test("128 distinct offline cases run once across three independent code-only jobs", () => {
  const ids = new Set();
  for (const [name, suites, count] of [
    ["slack-baseline", ["slack", "user-cases"], 50],
    ["everyday-baseline", ["everyday", "workflows"], 52],
    ["core-baseline", ["core"], 26],
  ]) {
    const block = job(name);
    assert.match(block, /^    needs: changes$/m);
    assert.match(block, /^    if: needs\.changes\.outputs\.docs_only != 'true'$/m);
    assert.match(block, /image: postgres:16-alpine/);
    assert.match(block, /timeout-minutes: 15/);
    assert.deepEqual([...block.matchAll(/^      - run: pnpm evals:([\w-]+):baseline$/gm)].map(m => m[1]), suites);
    assert.match(block, /pnpm install --frozen-lockfile/);
    assert.match(block, /docker pull ghcr\.io\/vercel\/eve:dockerfile-ab54608e02d2/);
    assert.doesNotMatch(block, /:live|--live|AI_GATEWAY_API_KEY|VERCEL_OIDC_TOKEN/);
    const before = ids.size;
    for (const suite of suites) {
      assert.equal(workflow.split("pnpm evals:" + suite + ":baseline").length, 2);
      const manifest = new URL(`../apps/web/evals/${suite}/baseline.json`, import.meta.url);
      const { scenarios } = JSON.parse(readFileSync(manifest, "utf8"));
      for (const { id, lane, mode } of scenarios) {
        if (!["protocol", "billing"].includes(lane ?? mode)) continue;
        assert.ok(!ids.has(id), "Duplicate offline case " + id);
        ids.add(id);
      }
    }
    assert.equal(ids.size - before, count, name);
  }
  assert.equal(ids.size, 128);
  assert.doesNotMatch(job("core-baseline"), /playwright|firefox/i);
  assert.match(job("everyday-baseline"), /playwright-core install-deps firefox/);
  assert.match(job("everyday-baseline"), /playwright-core install firefox/);
});

test("ci-pass checks all siblings even after a skip or failure", () => {
  const gate = job("ci-pass");
  assert.match(gate, /needs: \[changes, static, test, slack-baseline, everyday-baseline, core-baseline, gitleaks\]/);
  assert.match(gate, /if: always\(\)/);
  const script = gate.split("run: |\n")[1];
  assert.ok(script);
  const jobs = ["CHANGES", "STATIC", "TEST", "SLACK_BASELINE", "EVERYDAY_BASELINE", "CORE_BASELINE", "GITLEAKS"];
  for (const key of jobs) {
    const name = key.toLowerCase().replaceAll("_", "-");
    assert.ok(gate.includes(key + ": ${{ needs." + name + ".result }}"));
  }
  assert.ok(gate.includes("DOCS_ONLY: ${{ needs.changes.outputs.docs_only }}"));
  const run = env => spawnSync("bash", ["-eu", "-c", script], { env }).status;
  for (const docsOnly of [true, false]) {
    const expected = Object.fromEntries(jobs.map(key => [key,
      docsOnly && ["TEST", "SLACK_BASELINE", "EVERYDAY_BASELINE", "CORE_BASELINE"].includes(key) ? "skipped" : "success"]));
    expected.DOCS_ONLY = String(docsOnly);
    assert.equal(run(expected), 0);
    for (const key of jobs) {
      for (const status of ["failure", "cancelled", "skipped", "success", ""]) {
        if (expected[key] !== status) assert.equal(run({ ...expected, [key]: status }), 1, key + " " + status);
      }
    }
  }
});
