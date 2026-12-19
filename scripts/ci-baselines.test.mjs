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

test("offline suites run once in two independent code-only jobs", () => {
  for (const [name, suites] of [["slack-baseline", ["slack", "user-cases"]], ["everyday-baseline", ["everyday", "workflows"]]]) {
    const block = job(name);
    assert.match(block, /^    needs: changes$/m);
    assert.match(block, /^    if: needs\.changes\.outputs\.docs_only != 'true'$/m);
    assert.match(block, /image: postgres:16-alpine/);
    assert.match(block, /timeout-minutes: 15/);
    assert.deepEqual([...block.matchAll(/^      - run: pnpm evals:([\w-]+):baseline$/gm)].map(m => m[1]), suites);
    for (const suite of suites) assert.equal(workflow.split("pnpm evals:" + suite + ":baseline").length, 2);
  }
  assert.match(job("everyday-baseline"), /playwright-core install-deps firefox/);
  assert.match(job("everyday-baseline"), /playwright-core install firefox/);
});

test("ci-pass checks both siblings even after a skip or failure", () => {
  const gate = job("ci-pass");
  assert.match(gate, /needs: \[changes, static, test, slack-baseline, everyday-baseline, gitleaks\]/);
  assert.match(gate, /if: always\(\)/);
  const script = gate.split("run: |\n")[1];
  assert.ok(script);
  const jobs = ["CHANGES", "STATIC", "TEST", "SLACK_BASELINE", "EVERYDAY_BASELINE", "GITLEAKS"];
  for (const key of jobs) {
    const name = key.toLowerCase().replaceAll("_", "-");
    assert.ok(gate.includes(key + ": ${{ needs." + name + ".result }}"));
  }
  assert.ok(gate.includes("DOCS_ONLY: ${{ needs.changes.outputs.docs_only }}"));
  const run = env => spawnSync("bash", ["-eu", "-c", script], { env }).status;
  for (const docsOnly of [true, false]) {
    const expected = Object.fromEntries(jobs.map(key => [key,
      docsOnly && ["TEST", "SLACK_BASELINE", "EVERYDAY_BASELINE"].includes(key) ? "skipped" : "success"]));
    expected.DOCS_ONLY = String(docsOnly);
    assert.equal(run(expected), 0);
    for (const key of jobs) {
      for (const status of ["failure", "cancelled", "skipped", "success", ""]) {
        if (expected[key] !== status) assert.equal(run({ ...expected, [key]: status }), 1, key + " " + status);
      }
    }
  }
});
