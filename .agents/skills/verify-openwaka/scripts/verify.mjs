#!/usr/bin/env node
/**
 * Isolated lifecycle helper for the verify-openwaka skill.
 *
 * Commands:
 *   launch [--run-id <id>] [--billing] [--stripe] [--one-time-top-ups]
 *     Starts a disposable local OpenWaka stack (migrated waka_e2e_verify_<id>_<rand> DB,
 *     next dev on a free loopback port, in-process fake email/connector/MCP/GitHub/
 *     OTLP/Dub/PostHog) in a detached daemon, waits until /login and
 *     /api/auth/get-session are ready, and prints state JSON.
 *
 *   doctor [--state <path> | --url <url>]
 *     Read-only health check confirming the target is up, matches HEAD (local),
 *     serves auth/UI endpoints, has a migrated DB (local), and has a supported
 *     headless browser driver available.
 *
 *   mail [--state <path>] --to <email> [--after <n>] [--wait <ms>]
 *     Reads the fake Resend inbox of a local verification stack and waits for
 *     a 6-digit email sign-in code sent to --to.
 *
 *   stop [--state <path>]
 *     Tears down only the verified daemon, child processes, and disposable DB for
 *     this run (including a run still starting up), removes scratch blobs, and
 *     preserves artifacts/ and logs/.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { startStack } from "../../../../scripts/e2e/stack.mjs";
import { dropDatabase, LOCAL_HOSTS, localDatabaseUrl, withAdmin } from "../../../../scripts/local-db.mjs";
import { envPath, loadRootEnv } from "../../../../scripts/root-env.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const E2E_DIR = join(ROOT, ".e2e");
const ACTIVE_LOCK = join(E2E_DIR, "verify-active.json");

function gitMeta() {
  const run = (args) => {
    try {
      return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
    } catch {
      return "unknown";
    }
  };
  return { commit: run(["rev-parse", "--short", "HEAD"]), branch: run(["rev-parse", "--abbrev-ref", "HEAD"]) };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Return the process command line for pid, or null if not running / unreadable. Works on Linux and macOS. */
function getProcessArgs(pid) {
  if (!isPidAlive(pid)) return null;
  try {
    const out = execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function isServePid(pid, runId) {
  const args = getProcessArgs(pid);
  return Boolean(args && args.includes("_serve") && args.includes(`--run-id ${runId}`));
}

function isWebPid(pid, webUrl) {
  if (!webUrl) return false;
  let port;
  try {
    port = new URL(webUrl).port;
  } catch {
    return false;
  }
  if (!port) return false;
  const args = getProcessArgs(pid);
  return Boolean(args && args.includes("next") && args.includes("dev") && args.includes(`--port ${port}`));
}

function isLockHolderAlive(lock) {
  if (!lock || !Number.isInteger(lock.pid)) return false;
  const args = getProcessArgs(lock.pid);
  if (!args) return false;
  if (lock.runId && args.includes("_serve") && args.includes(`--run-id ${lock.runId}`)) return true;
  if (args.includes("verify.mjs") && args.includes("launch")) return true;
  return false;
}

function signalProcess(pid, sig, group = false) {
  if (group) {
    try {
      process.kill(-pid, sig);
      return;
    } catch {}
  }
  try {
    process.kill(pid, sig);
  } catch {}
}

function findHeadlessBrowser() {
  const found = { chromiumHeadlessShell: null, firefox: null, egoBrowser: null };
  for (const dir of [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((n) => n.startsWith("chromium_headless_shell-")).sort().reverse()) {
      for (const sub of readdirSync(join(dir, name))) {
        const bin = join(dir, name, sub, "chrome-headless-shell");
        if (existsSync(bin)) {
          found.chromiumHeadlessShell = bin;
          break;
        }
      }
      if (found.chromiumHeadlessShell) break;
    }
    for (const name of readdirSync(dir).filter((n) => n.startsWith("firefox-")).sort().reverse()) {
      const candidates = [
        join(dir, name, "firefox/Nightly.app/Contents/MacOS/firefox"),
        join(dir, name, "firefox/firefox"),
      ];
      const bin = candidates.find((p) => existsSync(p));
      if (bin) {
        found.firefox = bin;
        break;
      }
    }
  }
  try {
    found.egoBrowser = execFileSync("which", ["ego-browser"], { encoding: "utf8" }).trim() || null;
  } catch {
    found.egoBrowser = null;
  }
  return found;
}

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return flags;
}

function resolveDatabaseUrl(database) {
  const dev = {};
  loadRootEnv(dev, envPath);
  return localDatabaseUrl(process.env.WAKA_E2E_DATABASE_URL || dev.DATABASE_URL, database);
}

/** Always append a random suffix so concurrent worktrees using the same --run-id never collide on Postgres DB names. */
function makeRunId(raw) {
  const suffix = randomBytes(3).toString("hex");
  const prefix = String(raw || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16);
  return prefix ? `${prefix}_${suffix}` : `${Date.now().toString(36)}_${suffix}`;
}

function validateRunId(raw) {
  const val = String(raw || "");
  if (!/^[a-z0-9_]{1,32}$/.test(val)) throw new Error(`Invalid run ID: ${val}`);
  return val;
}

function loadState(stateArg) {
  const path = stateArg ? resolve(process.cwd(), stateArg) : ACTIVE_LOCK;
  if (!existsSync(path)) {
    // If --state pointed at a state.json that hasn't been written yet while a matching lock is starting, fall back to ACTIVE_LOCK.
    if (stateArg && existsSync(ACTIVE_LOCK)) {
      try {
        const active = JSON.parse(readFileSync(ACTIVE_LOCK, "utf8"));
        if (active.statePath && resolve(active.statePath) === path) return active;
      } catch {}
    }
    throw new Error(`State file not found: ${path}. Run 'verify.mjs launch' first or pass --state <path>.`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (path === ACTIVE_LOCK && raw.statePath && existsSync(raw.statePath)) {
    return JSON.parse(readFileSync(raw.statePath, "utf8"));
  }
  return raw;
}

function acquireLock(runId, meta) {
  const payload = JSON.stringify({ runId, pid: process.pid, ...meta, starting: true }, null, 2);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(ACTIVE_LOCK, payload, { flag: "wx" });
      return;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let existing = null;
      try {
        existing = JSON.parse(readFileSync(ACTIVE_LOCK, "utf8"));
      } catch {}
      if (existing && isLockHolderAlive(existing)) {
        const status = existing.webUrl ? `webUrl=${existing.webUrl}` : "starting";
        console.error(
          `Refusing launch: an active verification stack is already running in this worktree (runId=${existing.runId}, pid=${existing.pid}, ${status}).\n` +
            `Use a separate Git worktree for parallel runs, or stop this stack first:\n` +
            `  node ${relative(ROOT, fileURLToPath(import.meta.url))} stop`,
        );
        process.exit(1);
      }
      rmSync(ACTIVE_LOCK, { force: true });
    }
  }
  console.error(`Refusing launch: lock ${ACTIVE_LOCK} is contended by another launch in this worktree.`);
  process.exit(1);
}

function releaseLockIfOwner(runId) {
  try {
    if (existsSync(ACTIVE_LOCK)) {
      const active = JSON.parse(readFileSync(ACTIVE_LOCK, "utf8"));
      if (active.runId === runId) rmSync(ACTIVE_LOCK, { force: true });
    }
  } catch {}
}

async function cmdServe(flags) {
  const runId = validateRunId(flags["run-id"]);
  const outDir = join(E2E_DIR, `verify-${runId}`);
  const artifactsDir = join(outDir, "artifacts");
  const statePath = join(outDir, "state.json");
  mkdirSync(artifactsDir, { recursive: true });

  const meta = gitMeta();
  let stack = null;
  let controlServer = null;
  let stopping = false;
  let stopRequested = false;
  let startSettled = false;

  const finalizeExit = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    try {
      await new Promise((resolveClose) => {
        if (!controlServer) return resolveClose();
        controlServer.close(() => resolveClose());
        controlServer.closeAllConnections?.();
      });
    } catch {}
    if (stack) {
      try {
        await stack.stop({ keep: false });
      } catch {}
    }
    rmSync(join(outDir, "blobs"), { recursive: true, force: true });
    releaseLockIfOwner(runId);
    process.exit(code);
  };

  // Register signal handlers BEFORE startStack() so interrupting startup waits for clean teardown.
  const requestStop = () => {
    stopRequested = true;
    if (startSettled) void finalizeExit(0);
  };
  process.on("SIGTERM", requestStop);
  process.on("SIGINT", requestStop);

  try {
    stack = await startStack({
      runId: `verify_${runId}`,
      outDir,
      keep: false,
      billing: Boolean(flags.billing),
      stripe: Boolean(flags.stripe),
      oneTimeTopUps: Boolean(flags["one-time-top-ups"]),
      distDir: ".next-e2e",
      log: () => {},
    });
  } catch (error) {
    startSettled = true;
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    await finalizeExit(1);
    return;
  }

  startSettled = true;
  if (stopRequested) {
    await finalizeExit(0);
    return;
  }

  controlServer = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        ok: true,
        runId,
        pid: process.pid,
        commit: meta.commit,
        branch: meta.branch,
        webUrl: stack.webUrl,
        database: stack.database,
      }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/mail") {
      const to = url.searchParams.get("to") || "";
      const after = Number(url.searchParams.get("after") || "0");
      const all = stack.mail.messages;
      const slice = all.slice(Number.isFinite(after) && after > 0 ? after : 0);
      const matched = to ? slice.filter((m) => m.to === to) : slice;
      const otps = matched.map((m) => /^(\d{6}) /.exec(m.subject)?.[1]).filter(Boolean);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        cursor: all.length,
        count: matched.length,
        latestOtp: otps.at(-1) ?? null,
        messages: matched.map((m) => ({ to: m.to, subject: m.subject })),
      }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/stop") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ stopping: true }));
      setImmediate(() => void finalizeExit(0));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolveListen, reject) => {
    controlServer.once("error", reject);
    controlServer.listen(0, "127.0.0.1", resolveListen);
  });
  const controlUrl = `http://127.0.0.1:${controlServer.address().port}`;

  const state = {
    runId,
    pid: process.pid,
    webPid: stack.processes?.web?.pid ?? null,
    webUrl: stack.webUrl,
    controlUrl,
    database: stack.database,
    databaseUrl: stack.databaseUrl,
    commit: meta.commit,
    branch: meta.branch,
    outDir,
    artifactsDir,
    logsDir: stack.logDir,
    statePath,
    starting: false,
    startedAt: new Date().toISOString(),
  };

  writeFileSync(statePath, JSON.stringify(state, null, 2));
  writeFileSync(ACTIVE_LOCK, JSON.stringify({
    runId,
    pid: process.pid,
    statePath,
    outDir,
    artifactsDir,
    database: stack.database,
    databaseUrl: stack.databaseUrl,
    webUrl: stack.webUrl,
    controlUrl,
    starting: false,
  }, null, 2));

  if (stopRequested) await finalizeExit(0);
}

async function cmdLaunch(flags) {
  mkdirSync(E2E_DIR, { recursive: true });
  const runId = makeRunId(flags["run-id"]);
  const outDir = join(E2E_DIR, `verify-${runId}`);
  const artifactsDir = join(outDir, "artifacts");
  const logsDir = join(outDir, "logs");
  const statePath = join(outDir, "state.json");
  const database = `waka_e2e_verify_${runId}`;
  const databaseUrl = resolveDatabaseUrl(database);
  const meta = gitMeta();

  acquireLock(runId, { statePath, outDir, artifactsDir, database, databaseUrl, webUrl: null, controlUrl: null });

  mkdirSync(artifactsDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
  const daemonLog = join(logsDir, "daemon.log");

  const serveArgs = [fileURLToPath(import.meta.url), "_serve", "--run-id", runId];
  if (flags.billing) serveArgs.push("--billing");
  if (flags.stripe) serveArgs.push("--stripe");
  if (flags["one-time-top-ups"]) serveArgs.push("--one-time-top-ups");

  const logFd = openSync(daemonLog, "a");
  let child;
  try {
    child = spawn(process.execPath, serveArgs, {
      cwd: ROOT,
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    child.unref();
    const initialState = {
      runId,
      pid: child.pid,
      webPid: null,
      webUrl: null,
      controlUrl: null,
      database,
      databaseUrl,
      commit: meta.commit,
      branch: meta.branch,
      outDir,
      artifactsDir,
      logsDir,
      statePath,
      starting: true,
      startedAt: new Date().toISOString(),
    };
    writeFileSync(statePath, JSON.stringify(initialState, null, 2));
    writeFileSync(ACTIVE_LOCK, JSON.stringify({
      runId,
      pid: child.pid,
      statePath,
      outDir,
      artifactsDir,
      database,
      databaseUrl,
      webUrl: null,
      controlUrl: null,
      starting: true,
    }, null, 2));
  } catch (error) {
    releaseLockIfOwner(runId);
    throw error;
  } finally {
    closeSync(logFd);
  }

  const cleanupFailedLaunch = async () => {
    if (isServePid(child.pid, runId)) {
      signalProcess(child.pid, "SIGTERM", false);
      const killDeadline = Date.now() + 30_000;
      while (Date.now() < killDeadline && isServePid(child.pid, runId)) await sleep(250);
      if (isServePid(child.pid, runId)) signalProcess(child.pid, "SIGKILL", true);
    }
    try {
      await dropDatabase(databaseUrl);
    } catch {}
    releaseLockIfOwner(runId);
  };

  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (existsSync(statePath)) {
      try {
        const state = JSON.parse(readFileSync(statePath, "utf8"));
        if (!state.starting && state.webUrl) {
          const sessionRes = await fetch(`${state.webUrl}/api/auth/get-session`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
          if (sessionRes && sessionRes.status === 200) {
            console.log(JSON.stringify(state, null, 2));
            return;
          }
        }
      } catch {}
    }
    if (!isServePid(child.pid, runId)) {
      const tail = existsSync(daemonLog) ? readFileSync(daemonLog, "utf8").split("\n").slice(-30).join("\n") : "";
      await cleanupFailedLaunch();
      console.error(`Verification stack daemon exited before becoming ready.\n${tail}`);
      process.exit(1);
    }
    await sleep(500);
  }
  await cleanupFailedLaunch();
  console.error(`Timed out waiting for verification stack to become ready. See ${daemonLog}`);
  process.exit(1);
}

async function cmdDoctor(flags) {
  const browsers = findHeadlessBrowser();
  const hasAnyDriver = Boolean(browsers.chromiumHeadlessShell || browsers.firefox || browsers.egoBrowser);

  if (flags.url) {
    const base = String(flags.url).replace(/\/$/, "");
    const checks = {};
    const loginRes = await fetch(`${base}/login`, { signal: AbortSignal.timeout(15_000) }).catch((e) => ({ error: e.message }));
    checks.login = loginRes.error ? { ok: false, error: loginRes.error } : { ok: loginRes.status < 400, status: loginRes.status };
    const sessionRes = await fetch(`${base}/api/auth/get-session`, { signal: AbortSignal.timeout(15_000) }).catch((e) => ({ error: e.message }));
    checks.authSession = sessionRes.error ? { ok: false, error: sessionRes.error } : { ok: sessionRes.status === 200, status: sessionRes.status };
    checks.browsers = { ok: hasAnyDriver, ...browsers };
    const ok = checks.login.ok && checks.authSession.ok && checks.browsers.ok;
    console.log(JSON.stringify({ ok, mode: "remote", url: base, checks }, null, 2));
    process.exit(ok ? 0 : 1);
  }

  const state = loadState(flags.state);
  if (state.starting || !state.webUrl || !state.controlUrl) {
    console.log(JSON.stringify({
      ok: false,
      mode: "local",
      runId: state.runId,
      error: "Verification stack is still starting or was interrupted during startup. Wait for launch to finish or run 'verify.mjs stop'.",
      starting: true,
      pidAlive: isServePid(state.pid, state.runId),
    }, null, 2));
    process.exit(1);
  }

  const head = gitMeta();
  const checks = {};

  checks.process = { ok: isServePid(state.pid, state.runId), pid: state.pid, webPid: state.webPid };
  checks.commit = { ok: state.commit === head.commit, running: state.commit, head: head.commit, branch: head.branch };

  const webHost = new URL(state.webUrl).hostname;
  checks.loopback = { ok: LOCAL_HOSTS.has(webHost), webUrl: state.webUrl };

  const ctrl = await fetch(`${state.controlUrl}/health`, { signal: AbortSignal.timeout(5_000) })
    .then(async (r) => ({ ok: r.ok, body: await r.json() }))
    .catch((e) => ({ ok: false, error: e.message }));
  checks.control = { ok: Boolean(ctrl.ok && ctrl.body?.runId === state.runId), ...ctrl };

  const login = await fetch(`${state.webUrl}/login`, { signal: AbortSignal.timeout(15_000) })
    .then((r) => ({ ok: r.status === 200, status: r.status }))
    .catch((e) => ({ ok: false, error: e.message }));
  checks.login = login;

  const session = await fetch(`${state.webUrl}/api/auth/get-session`, { signal: AbortSignal.timeout(15_000) })
    .then((r) => ({ ok: r.status === 200, status: r.status }))
    .catch((e) => ({ ok: false, error: e.message }));
  checks.authSession = session;

  try {
    const exists = await withAdmin(state.databaseUrl, async (admin) => {
      const r = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [state.database]);
      return r.rowCount === 1;
    });
    checks.database = { ok: exists, database: state.database };
  } catch (error) {
    checks.database = { ok: false, database: state.database, error: error instanceof Error ? error.message : String(error) };
  }

  checks.browsers = { ok: hasAnyDriver, ...browsers };

  const ok = Object.values(checks).every((c) => c.ok);
  console.log(JSON.stringify({ ok, mode: "local", runId: state.runId, artifactsDir: state.artifactsDir, checks }, null, 2));
  process.exit(ok ? 0 : 1);
}

async function cmdMail(flags) {
  const state = loadState(flags.state);
  if (!state.controlUrl) throw new Error("Verification stack is not ready yet (missing controlUrl).");
  const to = flags.to || "";
  const after = Number(flags.after || "0");
  const waitMs = Number(flags.wait || "15000");
  const deadline = Date.now() + waitMs;

  for (;;) {
    const qs = new URLSearchParams();
    if (to) qs.set("to", to);
    if (after > 0) qs.set("after", String(after));
    const res = await fetch(`${state.controlUrl}/mail?${qs}`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`control /mail returned HTTP ${res.status}`);
    const data = await res.json();
    if (!to || data.latestOtp || Date.now() >= deadline) {
      console.log(JSON.stringify(data, null, 2));
      if (to && !data.latestOtp) process.exit(1);
      return;
    }
    await sleep(250);
  }
}

async function cmdStop(flags) {
  let state = loadState(flags.state);
  const runId = state.runId;
  const outDir = state.outDir || join(E2E_DIR, `verify-${runId}`);
  const artifactsDir = state.artifactsDir || join(outDir, "artifacts");
  const database = state.database || `waka_e2e_verify_${runId}`;
  const databaseUrl = state.databaseUrl || resolveDatabaseUrl(database);

  const daemonMatched = isServePid(state.pid, runId);
  let requestedControlStop = false;
  if (state.controlUrl) {
    try {
      const res = await fetch(`${state.controlUrl}/stop`, { method: "POST", signal: AbortSignal.timeout(5_000) });
      requestedControlStop = res.ok;
    } catch {}
  }

  // Send SIGTERM only after verifying the PID belongs to this run's _serve daemon.
  if (!requestedControlStop && daemonMatched) {
    signalProcess(state.pid, "SIGTERM", false);
  }

  // If the daemon was interrupted mid-startup, give it time to let startStack() finish and run stack.stop() cleanly.
  const waitMs = state.starting ? 95_000 : 20_000;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && isServePid(state.pid, runId)) {
    await sleep(250);
  }
  if (isServePid(state.pid, runId)) {
    signalProcess(state.pid, "SIGKILL", true);
    await sleep(300);
  }

  // Re-read state.json in case _serve populated webPid/webUrl right before exiting.
  if (state.statePath && existsSync(state.statePath)) {
    try {
      state = JSON.parse(readFileSync(state.statePath, "utf8"));
    } catch {}
  }

  // Only signal webPid if its command line confirms it is this run's `next dev --port <port>`.
  if (state.webPid && isWebPid(state.webPid, state.webUrl)) {
    signalProcess(state.webPid, "SIGTERM", true);
    const webDeadline = Date.now() + 2_000;
    while (Date.now() < webDeadline && isWebPid(state.webPid, state.webUrl)) await sleep(100);
    if (isWebPid(state.webPid, state.webUrl)) {
      signalProcess(state.webPid, "SIGKILL", true);
      await sleep(300);
    }
  }

  // Ensure the disposable database is dropped even if the daemon crashed before cleanup.
  let dbExists = false;
  let databaseCheckError = null;
  try {
    dbExists = await withAdmin(databaseUrl, async (admin) => {
      const r = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
      return r.rowCount > 0;
    });
    if (dbExists) {
      await dropDatabase(databaseUrl);
      dbExists = false;
    }
  } catch (error) {
    databaseCheckError = error instanceof Error ? error.message : String(error);
  }

  rmSync(join(outDir, "blobs"), { recursive: true, force: true });
  releaseLockIfOwner(runId);

  const artifactsExist = existsSync(artifactsDir);
  const artifactFiles = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else artifactFiles.push(relative(artifactsDir, full));
    }
  };
  walk(artifactsDir);

  const webStillUp = state.webUrl
    ? await fetch(`${state.webUrl}/login`, { signal: AbortSignal.timeout(1_500) }).then(() => true).catch(() => false)
    : false;
  const pidAlive = isServePid(state.pid, runId);
  const webPidAlive = Boolean(state.webPid && isWebPid(state.webPid, state.webUrl));

  const ok = !pidAlive && !webPidAlive && !webStillUp && !dbExists && !databaseCheckError && artifactsExist;
  console.log(JSON.stringify({
    ok,
    runId,
    pidAlive,
    webPidAlive,
    webStillUp,
    databaseStillExists: dbExists,
    ...(databaseCheckError ? { databaseCheckError } : {}),
    artifactsDir,
    artifactsPreserved: artifactsExist,
    artifactCount: artifactFiles.length,
    artifactFiles,
  }, null, 2));
  process.exit(ok ? 0 : 1);
}

const [cmd, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);

try {
  if (cmd === "launch") await cmdLaunch(flags);
  else if (cmd === "_serve") await cmdServe(flags);
  else if (cmd === "doctor") await cmdDoctor(flags);
  else if (cmd === "mail") await cmdMail(flags);
  else if (cmd === "stop") await cmdStop(flags);
  else {
    console.error("Usage: verify.mjs <launch|doctor|mail|stop> [options]");
    process.exit(2);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
