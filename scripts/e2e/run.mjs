#!/usr/bin/env node
// pnpm e2e [spec…] [--grep text] [--shard 1/4] [--keep] [--video] [--report] [--story story.md] [--headed] [--list]
// Start a disposable local stack (stack.mjs), run cases from scripts/e2e/specs/*.spec.mjs in sequence and print results. Exit 1 on failure.
// See docs/testing.md#end-to-end-tests.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { root } from "../root-env.mjs";
import { createContext, registeredTests, setCurrentFile } from "./harness.mjs";
import { buildReport, gitInfo, shotFileName, testSlug } from "./report.mjs";
import { startStack } from "./stack.mjs";

const SPEC_DIR = resolve(root, "scripts/e2e/specs");

function parseArgs(argv) {
  const opts = { specs: [], keep: false, video: false, report: false, headed: false, list: false, grep: null, shard: null, bail: false, story: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    else if (arg === "--keep") opts.keep = true;
    else if (arg === "--video") opts.video = true;
    else if (arg === "--report") opts.report = opts.video = true;
    else if (arg === "--headed") opts.headed = true;
    else if (arg === "--list") opts.list = true;
    else if (arg === "--bail") opts.bail = true;
    else if (arg === "--grep") opts.grep = argv[++i];
    else if (arg === "--shard") {
      const [part, total] = (/^(\d+)\/(\d+)$/.exec(argv[++i] ?? "") ?? []).slice(1).map(Number);
      if (!(part >= 1 && part <= total)) {
        console.error("--shard takes a part and a total, such as 1/4");
        process.exit(2);
      }
      opts.shard = { part, total };
    }
    else if (arg === "--story") {
      opts.story = resolve(argv[++i] ?? "");
      opts.report = opts.video = true;
    }
    else if (arg === "-h" || arg === "--help") {
      console.log("usage: pnpm e2e [spec…] [--grep text] [--shard 1/4] [--keep] [--video] [--report] [--story file.md] [--headed] [--bail] [--list]");
      process.exit(0);
    } else if (arg.startsWith("--")) {
      console.error(`unknown flag ${arg}`);
      process.exit(2);
    } else opts.specs.push(arg);
  }
  return opts;
}

function specFiles(filters) {
  const all = readdirSync(SPEC_DIR)
    .filter((name) => name.endsWith(".spec.mjs"))
    .sort()
    .map((name) => join(SPEC_DIR, name));
  if (filters.length === 0) return all;
  const picked = all.filter((file) => filters.some((f) => basename(file).includes(basename(f).replace(/\.spec\.mjs$/, ""))));
  if (picked.length === 0) throw new Error(`no spec matches ${filters.join(", ")} (have ${all.map((f) => basename(f)).join(", ")})`);
  return picked;
}

function withTimeout(promise, ms, name) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${name}`)), ms);
    }),
  ]);
}

const stackKey = (test) => [test.billing, test.stripe, test.oneTimeTopUps].join();

const color = (code, text) => (process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const files = specFiles(opts.specs).filter((_, index) => !opts.shard || index % opts.shard.total === opts.shard.part - 1);
  for (const file of files) {
    setCurrentFile(relative(root, file));
    await import(pathToFileURL(file).href);
  }
  let tests = registeredTests();
  if (opts.grep) tests = tests.filter((t) => t.name.includes(opts.grep));
  if (opts.list) {
    for (const t of tests) console.log(`${t.file}  ${t.name}`);
    return 0;
  }
  if (tests.length === 0) throw new Error("no tests selected");
  // Each test gets the stack it asks for, whatever else runs with it. With billing on, a new team has no credits.
  tests = Object.values(Object.groupBy(tests, stackKey)).flat();

  const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const outDir = resolve(root, ".e2e", runId);
  mkdirSync(outDir, { recursive: true });
  console.log(`e2e run ${runId} → ${relative(root, outDir)}`);

  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const repo = gitInfo(root);
  let stack = null;
  const useStack = async (test, count) => {
    await stack?.stop();
    stack = null;
    const begin = Date.now();
    stack = await startStack({
      runId: count ? `${runId}_${count}` : runId,
      outDir: count ? join(outDir, `stack-${count}`) : outDir,
      keep: opts.keep, billing: test.billing, stripe: test.stripe, oneTimeTopUps: test.oneTimeTopUps,
      log: (line) => console.log(color("2", `  · ${line}`)),
    });
    console.log(color("2", `  · stack up in ${((Date.now() - begin) / 1000).toFixed(1)}s`));
  };

  let stopping = false;
  const onSignal = async () => {
    if (stopping) return;
    stopping = true;
    console.error("\ninterrupted; tearing down");
    await stack?.stop();
    process.exit(130);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const results = [];
  let stacks = 0;
  try {
    for (const [index, test] of tests.entries()) {
      if (index === 0 || stackKey(test) !== stackKey(tests[index - 1])) await useStack(test, stacks++);
      const slug = testSlug(index, test.name);
      const testDir = join(outDir, slug);
      // Number screenshots in capture order. shots.json records that order and captions for the report.
      const shotList = [];
      const artifacts = {
        videoDir: join(testDir, "video"),
        shot: (name, { caption, page } = {}) => {
          mkdirSync(testDir, { recursive: true });
          const file = shotFileName(shotList.length + 1, name);
          shotList.push({ file, name, caption: caption ?? name, ...(page ? { page } : {}) });
          writeFileSync(join(testDir, "shots.json"), JSON.stringify(shotList, null, 2));
          return join(testDir, file);
        },
      };
      // The tests of a run share a database, and a scheduler tick starts everything that is due in it.
      await stack.db.query("DELETE FROM reminder");
      const t = createContext({ stack, runOptions: opts, artifacts });
      const begin = Date.now();
      let error = null;
      try {
        await withTimeout(Promise.resolve().then(() => test.fn(t)), test.timeout, test.name);
      } catch (e) {
        error = e;
      }
      const { shots, pageErrors, videos } = await t.dispose({ failed: Boolean(error) });
      const ms = Date.now() - begin;
      results.push({
        name: test.name,
        file: test.file,
        dir: slug,
        ok: !error,
        ms,
        error: error ? String(error.stack ?? error) : null,
        shots,
        pageErrors,
        videos: videos.map((v) => ({ file: relative(testDir, v.file).split(sep).join("/"), label: v.label })),
      });
      console.log(`${error ? color("31", "✗") : color("32", "✓")} ${test.name} ${color("2", `(${(ms / 1000).toFixed(1)}s)`)}`);
      if (error) {
        console.log(color("31", indent(String(error.stack ?? error).split("\n").slice(0, 8).join("\n"))));
        for (const shot of shots) console.log(color("2", `    screenshot ${relative(root, shot)}`));
        if (pageErrors.length) console.log(color("2", indent(pageErrors.slice(0, 5).join("\n"))));
        if (opts.bail) break;
      }
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await stack?.stop();
  }

  const failed = results.filter((r) => !r.ok);
  const summary = {
    runId,
    git: repo,
    specs: [...new Set(tests.map((t) => t.file))],
    startedAt,
    finishedAt: new Date().toISOString(),
    total: tests.length,
    results,
  };
  writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(
    `\n${failed.length ? color("31", `${failed.length} failed`) : color("32", "all passed")}, ${results.length - failed.length}/${tests.length} passed in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
  console.log(color("2", `logs ${relative(root, join(outDir, "logs"))}  summary ${relative(root, join(outDir, "summary.json"))}`));
  if (opts.report) {
    try {
      const { standalone, bytes } = buildReport(outDir, { story: opts.story });
      console.log(`report ${relative(root, join(outDir, "report.html"))}  standalone ${standalone} (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
    } catch (e) {
      console.error(color("31", `report failed: ${e instanceof Error ? e.message : e}`));
    }
  }
  return failed.length || results.length < tests.length ? 1 : 0;
}

function indent(text) {
  return text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

if (!existsSync(SPEC_DIR)) mkdirSync(SPEC_DIR, { recursive: true });
main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
