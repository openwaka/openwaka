import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { shardCommands } from "./run-tests-shard.mjs";

test("native shards run every tracked web test file once and schedule each other suite once", t => {
  const cwd = mkdtempSync(join(tmpdir(), "waka-shards-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const web = fileURLToPath(new URL("../apps/web/", import.meta.url));
  const files = execFileSync("git", ["ls-files", "*.test.*"], { cwd: web, encoding: "utf8" }).trim().split("\n");
  // Tiny stand-ins at the same paths show which files the patterns and Node's sharding pick, without a database.
  for (const file of files) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), 'require("node:fs").appendFileSync("visited", ' + JSON.stringify(file + "\n") + ');');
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
      execFileSync(join(web, "node_modules/.bin/tsx"), ["--test", "--test-isolation=none", ...cmd.slice(flag + 1)], { cwd });
    }
  }
  const visited = readFileSync(join(cwd, "visited"), "utf8").trim().split("\n").sort();
  assert.deepEqual(visited, files.sort());
  assert.deepEqual(extra, [
    [1, "node", "scripts/test-db.mjs", "pnpm", "--filter", "./packages/**", "--if-present", "test"],
    [1, "pnpm", "run", "test:scripts"],
  ]);
});

test("the package test patterns match every tracked test file", () => {
  for (const name of ["db", "connector-client"]) {
    const cwd = fileURLToPath(new URL("../packages/" + name + "/", import.meta.url));
    const { scripts } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
    const matched = globSync([...scripts.test.matchAll(/"([^"]+)"/g)].map(([, pattern]) => pattern), { cwd });
    const files = execFileSync("git", ["ls-files", "*.test.*"], { cwd, encoding: "utf8" }).trim().split("\n");
    assert.deepEqual(files.filter(file => !matched.includes(file)), [], name);
  }
});

test("the root script patterns match every tracked test file outside apps and packages", () => {
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  const { scripts } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  const matched = globSync([...scripts["test:scripts"].matchAll(/"([^"]+)"/g)].map(([, pattern]) => pattern), { cwd });
  const files = execFileSync("git", ["ls-files", "*.test.*", ":!apps", ":!packages"], { cwd, encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(files.filter(file => !matched.includes(file)), []);
});

test("rejects malformed, extra and out-of-range shard arguments before starting any tests", () => {
  const cli = fileURLToPath(new URL("./run-tests-shard.mjs", import.meta.url));
  for (const args of [[], ["0/4"], ["5/4"], ["1/0"], ["1"], ["01/4"], ["1/4x"], ["1/99999999999999999"], ["1/4", "2/4"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage:.*<shard>\/<total>/);
  }
});
