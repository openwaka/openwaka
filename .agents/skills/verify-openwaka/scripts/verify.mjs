#!/usr/bin/env node
/**
 * Isolated lifecycle helper for the verify-openwaka skill.
 *
 * Commands:
 *   launch [--run-id <id>] [--billing] [--stripe] [--one-time-top-ups]
 *     Starts a disposable local OpenWaka stack (migrated waka_e2e_verify_<id> DB,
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
 *     Tears down only the daemon, child processes, and disposable DB for this run,
 *     removes scratch blobs, and preserves artifacts/ and logs/.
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

function loadState(stateArg) {
  const path = stateArg ? resolve(process.cwd(), stateArg) : ACTIVE_LOCK;
  if (!existsSync(path)) {
    throw new Error(`State file not found: ${path}. Run 'verify.mjs launch' first or pass --state <path>.`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (raw.statePath && existsSync(raw.statePath) && path === ACTIVE_LOCK) {
    return JSON.parse(readFileSync(raw.statePath, "utf8"));
  }
  return raw;
}

function sanitizeRunId(raw) {
  const cleaned = String(raw || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!cleaned) return `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  return cleaned.slice(0, 24);
}

async function cmdServe(flags) {
  const runId = sanitizeRunId(flags["run-id"]);
  const outDir = join(E2E_DIR, `verify-${runId}`);
  const artifactsDir = join(outDir, "artifacts");
  const statePath = join(outDir, "state.json");
  mkdirSync(artifactsDir, { recursive: true });

  const meta = gitMeta();
  const stack = await startStack({
    runId: `verify_${runId}`,
    outDir,
    keep: false,
    billing: Boolean(flags.billing),
    stripe: Boolean(flags.stripe),
    oneTimeTopUps: Boolean(flags["one-time-top-ups"]),
    distDir: ".next-e2e",
    log: () => {},
  });

  let stopping = false;
  let controlServer = null;

  const shutdown = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    try {
      await new Promise((resolveClose) => {
        if (!controlServer) return resolveClose();
        controlServer.close(() => resolveClose());
        controlServer.closeAllConnections?.();
      });
    } catch {}
    await stack.stop({ keep: false });
    rmSync(join(outDir, "blobs"), { recursive: true, force: true });
    try {
      if (existsSync(ACTIVE_LOCK)) {
        const active = JSON.parse(readFileSync(ACTIVE_LOCK, "utf8"));
        if (active.runId === runId) rmSync(ACTIVE_LOCK, { force: true });
      }
    } catch {}
    process.exit(code);
  };

  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGINT", () => void shutdown(0));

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
      setImmediate(() => void shutdown(0));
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
    startedAt: new Date().toISOString(),
  };

  writeFileSync(statePath, JSON.stringify(state, null, 2));
  writeFileSync(ACTIVE_LOCK, JSON.stringify({ runId, pid: process.pid, statePath, webUrl: stack.webUrl }, null, 2));
}

function acquireLock(runId, statePath) {
  const payload = JSON.stringify({ runId, pid: process.pid, statePath, webUrl: null, starting: true }, null, 2);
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
      if (existing && isPidAlive(existing.pid)) {
        const status = existing.webUrl ? `webUrl=${existing.webUrl}` : "starting";
        console.error(
          `Refusing launch: an active verification stack is already running in this worktree (runId=${existing.runId}, pid=${existing.pid}, ${status}).\n` +
            `Use a separate Git worktree for parallel runs, or stop this stack first:\n` +
            `  node ${relative(ROOT, fileURLToPath(import.meta.url))} stop --state ${existing.statePath}`,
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

async function cmdLaunch(flags) {
  mkdirSync(E2E_DIR, { recursive: true });
  const runId = sanitizeRunId(flags["run-id"]);
  const outDir = join(E2E_DIR, `verify-${runId}`);
  const statePath = join(outDir, "state.json");
  acquireLock(runId, statePath);

  const daemonLog = join(outDir, "logs", "daemon.log");
  mkdirSync(join(outDir, "logs"), { recursive: true });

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
    writeFileSync(ACTIVE_LOCK, JSON.stringify({ runId, pid: child.pid, statePath, webUrl: null, starting: true }, null, 2));
  } catch (error) {
    releaseLockIfOwner(runId);
    throw error;
  } finally {
    closeSync(logFd);
  }

  const cleanupFailedLaunch = async () => {
    if (isPidAlive(child.pid)) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        try {
          process.kill(child.pid, "SIGTERM");
        } catch {}
      }
      const killDeadline = Date.now() + 5_000;
      while (Date.now() < killDeadline && isPidAlive(child.pid)) await sleep(200);
      if (isPidAlive(child.pid)) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            process.kill(child.pid, "SIGKILL");
          } catch {}
        }
      }
    }
    try {
      const dev = {};
      loadRootEnv(dev, envPath);
      const dbUrl = localDatabaseUrl(process.env.WAKA_E2E_DATABASE_URL || dev.DATABASE_URL, `waka_e2e_verify_${runId}`);
      await dropDatabase(dbUrl);
    } catch {}
    releaseLockIfOwner(runId);
  };

  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (existsSync(statePath)) {
      const state = JSON.parse(readFileSync(statePath, "utf8"));
      const sessionRes = await fetch(`${state.webUrl}/api/auth/get-session`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (sessionRes && sessionRes.status === 200) {
        console.log(JSON.stringify(state, null, 2));
        return;
      }
    }
    if (!isPidAlive(child.pid)) {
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
  const head = gitMeta();
  const checks = {};

  checks.process = { ok: isPidAlive(state.pid), pid: state.pid, webPid: state.webPid };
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
    const migrations = await withAdmin(state.databaseUrl, async (admin) => {
      const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [state.database]);
      return exists.rowCount === 1;
    });
    checks.database = { ok: migrations, database: state.database };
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
  const state = loadState(flags.state);
  try {
    await fetch(`${state.controlUrl}/stop`, { method: "POST", signal: AbortSignal.timeout(5_000) });
  } catch {
    if (isPidAlive(state.pid)) {
      try {
        process.kill(state.pid, "SIGTERM");
      } catch {}
    }
  }

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && isPidAlive(state.pid)) {
    await sleep(250);
  }
  if (isPidAlive(state.pid)) {
    try {
      process.kill(state.pid, "SIGKILL");
    } catch {}
    await sleep(300);
  }
  if (state.webPid && isPidAlive(state.webPid)) {
    try {
      process.kill(-state.webPid, "SIGTERM");
    } catch {
      try {
        process.kill(state.webPid, "SIGTERM");
      } catch {}
    }
    const webDeadline = Date.now() + 2_000;
    while (Date.now() < webDeadline && isPidAlive(state.webPid)) await sleep(100);
    if (isPidAlive(state.webPid)) {
      try {
        process.kill(-state.webPid, "SIGKILL");
      } catch {
        try {
          process.kill(state.webPid, "SIGKILL");
        } catch {}
      }
      await sleep(300);
    }
  }

  // Ensure the disposable database is dropped even if the daemon was force-killed.
  let dbExists = false;
  let databaseCheckError = null;
  try {
    dbExists = await withAdmin(state.databaseUrl, async (admin) => {
      const r = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [state.database]);
      return r.rowCount > 0;
    });
    if (dbExists) {
      await dropDatabase(state.databaseUrl);
      dbExists = false;
    }
  } catch (error) {
    databaseCheckError = error instanceof Error ? error.message : String(error);
  }

  rmSync(join(state.outDir, "blobs"), { recursive: true, force: true });
  releaseLockIfOwner(state.runId);

  const artifactsExist = existsSync(state.artifactsDir);
  const artifactFiles = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else artifactFiles.push(relative(state.artifactsDir, full));
    }
  };
  walk(state.artifactsDir);

  const webStillUp = await fetch(`${state.webUrl}/login`, { signal: AbortSignal.timeout(1_500) })
    .then(() => true)
    .catch(() => false);
  const webPidAlive = Boolean(state.webPid && isPidAlive(state.webPid));

  const ok = !isPidAlive(state.pid) && !webPidAlive && !webStillUp && !dbExists && !databaseCheckError && artifactsExist;
  console.log(JSON.stringify({
    ok,
    runId: state.runId,
    pidAlive: isPidAlive(state.pid),
    webPidAlive,
    webStillUp,
    databaseStillExists: dbExists,
    ...(databaseCheckError ? { databaseCheckError } : {}),
    artifactsDir: state.artifactsDir,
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
