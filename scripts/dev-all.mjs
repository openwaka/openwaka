#!/usr/bin/env node
// One command for local development. In order:
//   1. create .env from .env.example with fresh local secrets when it is missing
//   2. use .data/blobs when no workspace bucket or local directory is configured
//   3. when DATABASE_URL points at this machine, check that a Postgres answers there and create the database if it is missing
//   4. pnpm install when pnpm-lock.yaml is newer than node_modules
//   5. apply database migrations
//   6. run web (the web package's dev script, next dev) in the foreground with prefixed logs; Ctrl-C stops it
// Usage: pnpm dev:all
import { spawn, spawnSync } from "node:child_process";
import pg from "pg";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { localGatewayHint } from "./local-gateway.mjs";
import { envPath, loadRootEnv, root } from "./root-env.mjs";
import { readS3IntegrationEnv } from "../packages/db/src/s3-env.ts";

// .env.example leaves the auth secret empty; a working local stack needs it filled.
export function localEnvFromExample(example, secret = () => randomBytes(32).toString("base64")) {
  return example.replace(/^BETTER_AUTH_SECRET=$/m, () => `BETTER_AUTH_SECRET=${secret()}`);
}

// Returns { user, database } when DATABASE_URL is the local Postgres on this machine, otherwise null.
export function localDatabase(databaseUrl) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    return null;
  }
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) return null;
  if ((url.port || "5432") !== "5432") return null;
  return { user: decodeURIComponent(url.username) || "waka", database: url.pathname.slice(1) || "waka" };
}

// Local file storage unless a bucket or directory is configured, so the console works without AWS.
export function localBlobDir(env) {
  if (readS3IntegrationEnv(env).WAKA_S3_BUCKET_NAME || env.WAKA_LOCAL_BLOB_DIR?.trim()) return undefined;
  return resolve(root, ".data/blobs");
}

export function webPort(env) {
  if (env.PORT) return env.PORT;
  try {
    return new URL(env.BETTER_AUTH_URL).port || "3000";
  } catch {
    return "3000";
  }
}

function step(title) {
  console.log(`\n\x1b[1m==> ${title}\x1b[0m`);
}

function run(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: "inherit", env: process.env, ...opts });
  if (result.status !== 0) {
    console.error(`\n${cmd} ${args.join(" ")} failed`);
    process.exit(result.status ?? 1);
  }
  return result;
}

function ensureEnvFile() {
  if (existsSync(envPath)) return;
  step("create .env from .env.example");
  writeFileSync(envPath, localEnvFromExample(readFileSync(resolve(root, ".env.example"), "utf8")));
}

/** The repository does not start a database: a local Postgres must already answer at DATABASE_URL. Creates the database in it when missing. */
async function ensureDatabase(db, databaseUrl) {
  step("postgres");
  const admin = new URL(databaseUrl);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  try {
    await client.connect();
  } catch (error) {
    console.error(
      `\nno Postgres is reachable at ${admin.hostname}:${admin.port || 5432} (${error instanceof Error ? error.message : error}).\n` +
        "Run a local Postgres and point DATABASE_URL in .env at it, for example postgresql://waka:waka@localhost:5432/waka.",
    );
    process.exit(1);
  }
  try {
    const exists = await client.query("select 1 from pg_database where datname = $1", [db.database]);
    if (exists.rowCount === 0) {
      step(`create database ${db.database}`);
      await client.query(`CREATE DATABASE "${db.database.replace(/"/g, '""')}"`);
    }
  } finally {
    await client.end();
  }
}

function ensureDependencies() {
  const marker = resolve(root, "node_modules/.modules.yaml");
  const lock = resolve(root, "pnpm-lock.yaml");
  if (existsSync(marker) && statSync(lock).mtimeMs <= statSync(marker).mtimeMs) return;
  step("pnpm install");
  run("pnpm", ["install", "--frozen-lockfile"]);
}

const colors = { web: "\x1b[36m" };

function startService(name, args) {
  // Own process group, so stopping a service also stops the next / tsx processes under pnpm.
  const child = spawn("pnpm", args, { cwd: root, env: process.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const prefix = `${colors[name]}[${name}]\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (line) => console.log(prefix + line));
  }
  return child;
}

async function main() {
  ensureEnvFile();
  loadRootEnv();
  const hint = localGatewayHint(process.env, "dev");
  if (hint) console.warn(hint);
  const blobDir = localBlobDir(process.env);
  if (blobDir) {
    process.env.WAKA_LOCAL_BLOB_DIR = blobDir;
    console.log(`workspace storage: ${blobDir}`);
  }

  const db = localDatabase(process.env.DATABASE_URL);
  if (db) await ensureDatabase(db, process.env.DATABASE_URL);
  ensureDependencies();

  step("apply database migrations");
  run("pnpm", ["db:migrate"]);

  const port = webPort(process.env);
  step(`web http://localhost:${port}  (Ctrl-C stops)`);
  const services = new Map([["web", startService("web", ["--filter", "@waka/web", "dev", "--port", port])]]);

  let stopping = false;
  let exitCode = 0;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    exitCode = code;
    for (const child of services.values()) {
      if (child.exitCode === null) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {}
      }
    }
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));

  for (const [name, child] of services) {
    child.on("exit", (code, signal) => {
      if (!stopping) {
        console.error(`\n[${name}] exited (${signal ?? code}); stopping the rest`);
        stop(code || 1);
      }
      services.delete(name);
      if (services.size === 0) process.exit(exitCode);
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
