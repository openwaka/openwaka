#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const usage = "Usage: node scripts/run-tests-shard.mjs <shard>/<total> (e.g. 1/4)";

export function shardCommands(shard) {
  const web = JSON.parse(readFileSync(new URL("../apps/web/package.json", import.meta.url), "utf8"));
  // Each group has its own migrated database, just as it does under pnpm test.
  const commands = web.scripts.test.split("&&").map(group => {
    const args = group.trim().split(/\s+/).map(arg => arg.replace(/^"(.*)"$/, "$1"));
    const testIndex = args.indexOf("--test");
    if (testIndex < 1 || args[testIndex - 1] !== "tsx" || !args[testIndex + 1]) {
      throw new Error("Expected tsx --test file patterns in apps/web/package.json: " + group);
    }
    args.splice(testIndex + 1, 0, "--test-shard=" + shard);
    return ["pnpm", "--dir", "apps/web", "exec", ...args];
  });
  if (shard.startsWith("1/")) {
    commands.push(
      ["node", "scripts/test-db.mjs", "pnpm", "--filter", "./packages/**", "--if-present", "test"],
      ["pnpm", "run", "test:scripts"],
    );
  }
  return commands;
}

if (import.meta.main) {
  const [shard, ...extra] = process.argv.slice(2);
  const parts = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard ?? "");
  if (!parts || extra.length || !Number.isSafeInteger(Number(parts[2])) || Number(parts[1]) > Number(parts[2])) {
    console.error(usage);
    process.exitCode = 2;
  } else {
    for (const [command, ...args] of shardCommands(shard)) {
      const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
      if (result.status !== 0) {
        console.error(command + " failed: " + (result.error?.message ?? result.signal ?? result.status));
        process.exitCode = result.status ?? 1;
        break;
      }
    }
  }
}
