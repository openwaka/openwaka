#!/usr/bin/env node
// Entrypoint of the OpenWaka image (Dockerfile) in the Docker Compose stack (docker/docker-compose.yaml).
// See docker/README.md.
//
//   init           As root, before any other service: create the stack's secrets once and give the app user its
//                  volume.
//   web (default)  Read the secrets, apply database migrations, build the Eve agent against the sandbox daemon,
//                  then serve the web app and the agent.
//   <command...>   Run a command with the same environment, for example `docker compose run --rm web pnpm credits:grant`.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chownSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// Node strips the types of this file, so the rule that refuses the settings is the one the app enforces.
import { validateModelEndpoint } from "../apps/web/lib/model-endpoint.ts";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const web = join(root, "apps/web");

/** One file per secret in the secrets volume. The values never leave the Docker host. */
export const STACK_SECRETS = {
  // Hex: the value goes into DATABASE_URL unescaped.
  "postgres-password": () => randomBytes(24).toString("hex"),
  "auth-secret": () => randomBytes(32).toString("base64"),
  "storage-access-key": () => randomBytes(10).toString("hex"),
  "storage-secret-key": () => randomBytes(32).toString("hex"),
};

/**
 * Create each missing secret and keep the existing ones: a second run changes nothing. Returns the names created.
 * An empty file is what an interrupted first run can leave behind; it counts as missing.
 */
export function ensureSecrets(dir, secrets = STACK_SECRETS) {
  mkdirSync(dir, { recursive: true });
  const created = [];
  for (const [name, generate] of Object.entries(secrets)) {
    const file = join(dir, name);
    if (existsSync(file) && statSync(file).size > 0) continue;
    // Write beside the file and rename, so the secret appears complete or not at all.
    // Readable by every service that mounts the volume: Postgres, the storage server and the app run as different users.
    const draft = `${file}.tmp`;
    rmSync(draft, { force: true });
    writeFileSync(draft, generate(), { mode: 0o444, flag: "wx" });
    renameSync(draft, file);
    created.push(name);
  }
  return created;
}

/** The image's app user, `node`. The sandbox daemon gives its socket to the same group (docker-compose.yaml). */
const APP_UID = 1000;
const APP_GID = 1000;
/** Eve's session state (its local Workflow world) and the files it shares with the sandbox daemon. */
const APP_VOLUMES = [".workflow-data", "sandbox-cache"];

const isSet = (value) => Boolean(value?.trim());

/** Variables that select the app's workspace storage. With one of them set, the stack leaves storage to docker/.env. */
const STORAGE_SELECTORS = ["S3_BUCKET_NAME", "WAKA_S3_BUCKET_NAME", "WAKA_AWS_REGION", "WAKA_AWS_ROLE_ARN", "WAKA_LOCAL_BLOB_DIR"];

/**
 * The variables the stack fills in for the app from its secrets directory. A value already set in the environment
 * (docker/.env) wins, so an external database or bucket replaces the bundled one. Returns nothing without a secrets
 * directory, when the image runs outside the Compose stack.
 */
export function stackEnv(env, dir, read = (file) => readFileSync(file, "utf8").trim()) {
  if (!dir || !existsSync(dir)) return {};
  const secret = (name) => read(join(dir, name));
  const out = {};
  // Migrations run on DATABASE_URL_UNPOOLED when it is set (packages/db/scripts/migrate.mjs), so either variable
  // means an external database: the bundled URL beside it would split migrations and the app across two databases.
  if (!isSet(env.DATABASE_URL) && !isSet(env.DATABASE_URL_UNPOOLED)) {
    out.DATABASE_URL = `postgresql://waka:${secret("postgres-password")}@db:5432/waka`;
  }
  if (!isSet(env.BETTER_AUTH_SECRET)) out.BETTER_AUTH_SECRET = secret("auth-secret");
  // One storage connection as a unit: the bundled server only when nothing selects another one. Any of these makes
  // the app read its own set of variables (readS3IntegrationEnv, packages/db/src/s3-env.ts) or a local directory.
  if (!STORAGE_SELECTORS.some((name) => isSet(env[name]))) {
    Object.assign(out, {
      S3_BUCKET_NAME: "waka",
      AWS_REGION: "us-east-1",
      AWS_ACCESS_KEY_ID: secret("storage-access-key"),
      AWS_SECRET_ACCESS_KEY: secret("storage-secret-key"),
      WAKA_S3_ENDPOINT: "http://storage:8333",
      WAKA_S3_FORCE_PATH_STYLE: "1",
    });
  }
  return out;
}

/**
 * Settings that start but leave the stack unusable, each with what to do instead. Email sign-in codes replace
 * password sign-in when RESEND_API_KEY is set, and their bot check (Vercel BotID) answers 500 outside Vercel.
 * DATABASE_URL_UNPOOLED alone would migrate that database and leave the app without one. An incomplete model
 * endpoint, or one with billing, makes the app answer HTTP 500 to every request.
 */
export function unsupportedSettings(env) {
  const problems = [];
  if (isSet(env.RESEND_API_KEY)) {
    problems.push("RESEND_API_KEY is set. It replaces password sign-in with email codes, which need Vercel BotID and fail on this stack. Remove it from docker/.env.");
  }
  if (isSet(env.DATABASE_URL_UNPOOLED) && !isSet(env.DATABASE_URL)) {
    problems.push("DATABASE_URL_UNPOOLED is set without DATABASE_URL. Set both to use an external database, or remove it from docker/.env to use the bundled one.");
  }
  try {
    validateModelEndpoint(env);
  } catch (error) {
    problems.push(`${error.message} Fix it in docker/.env.`);
  }
  return problems;
}

function step(title) {
  console.log(`\n==> ${title}`);
}

function run(title, command, args, cwd) {
  step(title);
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env });
  if (result.status === 0) return;
  console.error(`\n${title} failed${result.error ? `: ${result.error.message}` : ""}.`);
  process.exit(result.status || 1);
}

/** Run the long-lived process in the foreground and pass container stop signals on to it. */
function serve(command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: "inherit", env: process.env });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
  child.on("error", (error) => {
    console.error(`${command} failed to start: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => process.exit(signal ? 143 : (code ?? 1)));
}

function init() {
  const dir = process.env.WAKA_SECRETS_DIR;
  if (!dir) throw new Error("WAKA_SECRETS_DIR is required for init.");
  const created = ensureSecrets(dir);
  console.log(created.length ? `created secrets: ${created.join(", ")}` : "secrets already exist");
  // The app's volumes inside apps/web/.eve. The sandbox daemon mounts one of them too and may create it as root.
  for (const name of APP_VOLUMES) {
    const mount = join(web, ".eve", name);
    mkdirSync(mount, { recursive: true });
    chownSync(mount, APP_UID, APP_GID);
  }
}

function startWeb() {
  const problems = unsupportedSettings(process.env);
  if (problems.length) {
    for (const problem of problems) console.error(`\nNot supported with Docker Compose: ${problem}`);
    process.exit(78);
  }
  run("apply database migrations", process.execPath, ["scripts/migrate.mjs"], join(root, "packages/db"));
  // Eve records the sandbox template of this build on the daemon it will run on, so the agent is built here, not in
  // the image. The first start pulls the sandbox base image and installs the workspace packages, which takes minutes.
  run("build the Eve agent and prepare its sandbox template", join(web, "node_modules/.bin/eve"), ["build"], web);
  step("start OpenWaka");
  serve(join(web, "node_modules/.bin/next"), ["start", "--hostname", "0.0.0.0", "--port", process.env.PORT || "3000"], web);
}

if (import.meta.main) {
  const [command = "web", ...args] = process.argv.slice(2);
  if (command === "init") {
    init();
  } else {
    Object.assign(process.env, stackEnv(process.env, process.env.WAKA_SECRETS_DIR));
    if (command === "web") startWeb();
    else serve(command, args, process.cwd());
  }
}
