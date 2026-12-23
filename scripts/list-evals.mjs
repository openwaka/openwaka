#!/usr/bin/env node
// Load every eval file and print what each defines. Eve bundles the files one at a time, so give each folder its own process.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { root } from "./root-env.mjs";

const evals = join(root, "apps/web/evals");
const folders = readdirSync(evals, { recursive: true }).filter(file => file.endsWith(".eval.ts")).map(file => file.split(/[\\/]/)[0]);
// Start with the largest, so the last process to finish starts first.
const count = Map.groupBy(folders, folder => folder);
const queue = [...count.keys()].sort((a, b) => count.get(b).length - count.get(a).length);

async function worker() {
  for (let folder; (folder = queue.shift());) {
    const child = spawn("pnpm", ["--filter", "@waka/web", "exec", "eve", "eval", folder, "--list"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", text => { output += text; });
    const code = await new Promise((resolve, reject) => child.on("error", reject).on("close", resolve));
    process.stdout.write(output);
    if (code !== 0) {
      console.error(`Could not list evals/${folder} (exit ${code})`);
      process.exitCode = 1;
    }
  }
}
await Promise.all(Array.from({ length: Math.min(availableParallelism(), queue.length) }, worker));
