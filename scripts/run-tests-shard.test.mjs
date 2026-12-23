import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { shardCommands } from "./run-tests-shard.mjs";

test("native shards execute every file in the web manifest once and schedule each other suite once", t => {
  const cwd = mkdtempSync(join(tmpdir(), "waka-shards-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const web = JSON.parse(readFileSync(new URL("../apps/web/package.json", import.meta.url), "utf8"));
  const files = web.scripts.test.match(/[^\s]+\.test\.[cm]?[jt]sx?\b/g);
  // Use tiny stand-ins for the actual manifest files to observe Node's sharding without a database.
  for (const file of files) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file + ".cjs"), 'require("node:fs").appendFileSync("visited", ' + JSON.stringify(file + "\n") + ');');
  }
  const extra = [];
  for (let index = 1; index <= 4; index++) {
    for (const cmd of shardCommands(index + "/4")) {
      const flag = cmd.indexOf("--test");
      if (flag === -1) {
        extra.push([index, ...cmd]);
        continue;
      }
      assert.deepEqual(cmd.slice(0, flag), ["pnpm", "--dir", "apps/web", "exec", "node", "../../scripts/test-db.mjs", "tsx"]);
      assert.equal(cmd[flag + 1], "--test-shard=" + index + "/4");
      execFileSync(process.execPath, ["--test", "--test-isolation=none", cmd[flag + 1], ...cmd.slice(flag + 2).map(file => file + ".cjs")], { cwd });
    }
  }
  const visited = readFileSync(join(cwd, "visited"), "utf8").trim().split("\n").sort();
  assert.deepEqual(visited, files.sort());
  assert.equal(new Set(visited).size, files.length);
  assert.deepEqual(extra, [
    [1, "node", "scripts/test-db.mjs", "pnpm", "--filter", "./packages/**", "--if-present", "test"],
    [1, "pnpm", "run", "test:scripts"],
  ]);
});

test("every web test file is in the manifest that CI runs", () => {
  const web = fileURLToPath(new URL("../apps/web/", import.meta.url));
  const listed = new Set(JSON.parse(readFileSync(join(web, "package.json"), "utf8")).scripts.test.split(" "));
  const files = execFileSync("git", ["ls-files", "*.test.ts", "*.test.tsx"], { cwd: web, encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(files.filter(file => !listed.has(file)), []);
});

test("rejects malformed, extra and out-of-range shard arguments before starting any tests", () => {
  const cli = fileURLToPath(new URL("./run-tests-shard.mjs", import.meta.url));
  for (const args of [[], ["0/4"], ["5/4"], ["1/0"], ["1"], ["01/4"], ["1/4x"], ["1/99999999999999999"], ["1/4", "2/4"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage:.*<shard>\/<total>/);
  }
});
