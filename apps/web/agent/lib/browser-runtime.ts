import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SandboxSession } from "eve/sandbox";

import { BROWSER_COMMAND, BROWSER_GUARD, BROWSER_RUN } from "./browser-guard";

/** The browser command in the sandbox. Absolute, so nothing in a user's PATH can replace it. */
export const BROWSER_BINARY = "/usr/local/bin/waka-browser";
const HOME = "/opt/waka-browser";

const file = (path: string, content: string, mode: string) =>
  `echo ${Buffer.from(content).toString("base64")} | base64 -d | sudo -n tee ${path} >/dev/null && sudo -n chmod ${mode} ${path}`;

// End-to-end runs replace the browser with a script that answers from fixed pages.
const fake = process.env.WAKA_E2E_BROWSER_CLI;
const INSTALL = fake ? [file(BROWSER_BINARY, readFileSync(fake, "utf8"), "755")] : [
  "sudo -n useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin waka-browser",
  // agent-browser publishes no Chrome for Linux on ARM, so Playwright installs the browser on both architectures.
  `sudo -n npm install --prefix ${HOME} --no-audit --no-fund --no-save agent-browser@0.45.0 playwright-core@1.64.0 ws@8.23.4`,
  "sudo -n apt-get update -qq",
  "sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends fonts-noto-cjk fonts-noto-color-emoji",
  `sudo -n env PLAYWRIGHT_BROWSERS_PATH=${HOME}/browsers ${HOME}/node_modules/.bin/playwright-core install --with-deps --only-shell chromium`,
  "sudo -n apt-get clean",
  `sudo -n ln -s "$(ls -d ${HOME}/browsers/chromium_headless_shell-*/*/chrome-headless-shell)" ${HOME}/chrome`,
  file(`${HOME}/guard.mjs`, BROWSER_GUARD, "644"),
  file(`${HOME}/run`, BROWSER_RUN, "755"),
  file(BROWSER_BINARY, BROWSER_COMMAND, "755"),
  `${HOME}/run --version`,
];

/** Eve rebuilds a template when its environment changes, not when an imported module does. */
export const BROWSER_SETUP = createHash("sha256").update(INSTALL.join("\n")).digest("hex").slice(0, 16);

export async function installBrowser(sandbox: Pick<SandboxSession, "run">) {
  const result = await sandbox.run({ command: "set -e\n" + INSTALL.join("\n") });
  if (result.exitCode !== 0) throw new Error("Could not prepare the browser sandbox: " + result.stderr.slice(-2_000));
}
