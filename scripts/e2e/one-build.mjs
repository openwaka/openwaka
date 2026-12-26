// One build of apps/web that every server of a run starts from, so no server compiles its pages again. The GitHub run uses
// it (.github/workflows/e2e.yml); without WAKA_E2E_PREBUILT the stack starts `next dev`. See docs/testing.md#one-build-for-the-whole-run.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { root } from "../root-env.mjs";

const web = join(root, "apps/web");
export const BUILD_DIR = ".next-e2e-built";

/** Next writes these values into the build. It holds a placeholder for each, and every server puts in its own value or nothing. */
export const PLACEHOLDERS = {
  NEXT_PUBLIC_POSTHOG_KEY: "phc_e2e_e2e_e2e",
  NEXT_PUBLIC_POSTHOG_HOST: "http://127.0.0.1:65124",
  NEXT_PUBLIC_META_PIXEL_ID: "990000651240001",
};
// Only routes-manifest.json holds these two, for the rewrites to Eve and the redirects of the share host.
const EVE = "http://127.0.0.1:65123", DOCS = "http://127.0.0.1:65125";
export const BUILD_ENV = { ...PLACEHOLDERS, EVE_BASE_URL: EVE, WAKA_DOCS_PUBLIC_ORIGIN: DOCS };

/** next.config.ts allows a development build with this flag, so test sign-in and the fake services work as in `next dev`. */
const MODE = { NODE_ENV: "development", WAKA_E2E_PREBUILT: "1" };

/** The host as a redirect pattern in routes-manifest.json. */
const pattern = (origin) => new URL(origin).host.replaceAll(".", "\\\\.");

export function assertPlaceholders(env) {
  const missing = Object.keys(env).filter((name) => name.startsWith("NEXT_PUBLIC_") && env[name] && !(name in PLACEHOLDERS));
  if (missing.length) throw new Error(`Next writes ${missing.join(", ")} into the build, so this server would not see its value. Add a placeholder to PLACEHOLDERS in scripts/e2e/one-build.mjs.`);
}

/** The text of a build file with the server's own values in place of the placeholders. */
export function withOwnValues(text, env) {
  text = text.replaceAll(EVE, env.EVE_BASE_URL).replaceAll(BUILD_DIR, env.WAKA_NEXT_DIST_DIR);
  for (const [name, placeholder] of Object.entries(PLACEHOLDERS)) text = text.replaceAll(placeholder, env[name] ?? "");
  return env.WAKA_DOCS_PUBLIC_ORIGIN ? text.replaceAll(pattern(DOCS), pattern(env.WAKA_DOCS_PUBLIC_ORIGIN)) : text;
}

/** Builds with `env`, which has the values of BUILD_ENV. Returns the number of files that hold a placeholder. */
export function build(env) {
  // "compile" leaves out the prerendered pages, which would keep the address of the build.
  const { status } = spawnSync("pnpm", ["--filter", "@waka/web", "exec", "next", "build", "--experimental-build-mode", "compile"], { env: { ...env, ...MODE }, stdio: "inherit" });
  if (status !== 0) throw new Error("next build failed");
  const dir = join(web, BUILD_DIR);
  const args = Object.values(PLACEHOLDERS).flatMap((value) => ["-e", value]);
  const files = execFileSync("grep", ["-rlFI", "--exclude=*.map", ...args, "server", "static"], { cwd: dir, encoding: "utf8" }).trim().split("\n");
  writeFileSync(join(dir, "e2e-placeholders.json"), JSON.stringify(files));
  return files.length;
}

/** Gives a server its own copy of the build in WAKA_NEXT_DIST_DIR and returns the environment to start it with. */
export function useBuild(env) {
  assertPlaceholders(env);
  const from = join(web, BUILD_DIR), to = join(web, env.WAKA_NEXT_DIST_DIR);
  rmSync(to, { recursive: true, force: true });
  execFileSync("cp", ["-al", from, to]);
  for (const file of ["routes-manifest.json", "required-server-files.json", ...JSON.parse(readFileSync(join(from, "e2e-placeholders.json"), "utf8"))]) {
    // The copy shares its files with the build. Remove the link first, or the build itself changes.
    rmSync(join(to, file));
    writeFileSync(join(to, file), withOwnValues(readFileSync(join(from, file), "utf8"), env));
  }
  return { ...env, ...MODE, EVE_NEXT_PRODUCTION_ORIGIN: env.EVE_BASE_URL };
}
