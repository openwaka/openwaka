#!/usr/bin/env node
// Vercel builds migrate the deployment's database before building Next.js and its Eve service.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env;
const target = env.VERCEL_ENV ?? "local";

function run(command, args, extraEnv = {}, marker = "step_failed") {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", env: { ...env, ...extraEnv } });
  if (result.status !== 0) {
    console.error(`[vercel-build] ${command} ${args.join(" ")} failed with ${result.status ?? result.signal}`);
    console.error(`[vercel-build] ${marker} target=${target}`);
    process.exit(result.status ?? 1);
  }
}

const hosted = target === "production" || target === "preview";
if (env.VERCEL === "1" && !hosted) {
  console.error("[vercel-build] enable Vercel system environment variables so the build can identify its deployment target");
  process.exit(1);
}
run("pnpm", ["--filter", "@waka/web", "exec", "tsx", "-e",
  "require('./lib/billing/settings.ts').validateBillingSettings()"], {}, "billing_settings_invalid");
run("pnpm", ["--filter", "@waka/web", "exec", "tsx", "-e",
  "require('./lib/connector-oauth-apps.ts').validateConnectorOAuthApps()"], {}, "connector_oauth_apps_invalid");

if (hosted) run(process.execPath, ["scripts/check-deploy-env.mjs", "--vercel"], {}, "deploy_env_invalid");

const direct = env.DATABASE_URL_UNPOOLED?.trim();
if (target === "preview") {
  const productionEndpoint = env.WAKA_PRODUCTION_DB_ENDPOINT?.trim();
  if (!productionEndpoint) {
    console.error("[vercel-build] preview: set WAKA_PRODUCTION_DB_ENDPOINT before migrating");
    process.exit(1);
  }
  if ([direct, env.DATABASE_URL].some((url) => url?.includes(productionEndpoint))) {
    console.error("[vercel-build] preview: database points at the production endpoint; refusing to build");
    process.exit(1);
  }
}

if (hosted) {
  // Use a direct connection for the PostgreSQL advisory lock. Next.js retains the pooled URL.
  console.info(`[vercel-build] ${target}: Drizzle migrations on DATABASE_URL_UNPOOLED`);
  run("pnpm", ["--filter", "@waka/db", "migrate:deploy"], { DATABASE_URL_UNPOOLED: direct }, "migrate_failed");
}

run("pnpm", ["--filter", "@waka/web", "build"], {}, "build_failed");
