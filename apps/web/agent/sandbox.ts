import { defineSandbox, type SandboxSession } from "eve/sandbox";
import { DockerSandbox } from "eve/sandbox/docker";
import { VercelSandbox } from "eve/sandbox/vercel";

import { logEvent } from "../lib/event-log";
import { BROWSER_DRIVER } from "./lib/browser-driver";

// The Ubuntu image pinned by Eve 1.6.1. The hosted mount test uses the same image.
export const VERCEL_WORKSPACE_IMAGE = "vcr.vercel.com/vercel/eve/base:dockerfile-a22b7f0d63c2";
// Eve rebuilds templates only when this file's text changes, so browser.test.ts fails until this matches the driver.
export const BROWSER_DRIVER_SHA256 = "21be9170d2861f85fab10928668653945eb015091849b9021234c047500aecb2";
// Chrome Headless Shell runs as its own user: the agent's shell cannot read its cookies or drive it past the approval checks.
export const BROWSER_INSTALL = [
  "sudo -n useradd --system --create-home --home-dir /var/lib/waka-browser --shell /usr/sbin/nologin waka-browser",
  "&& sudo -n chmod 700 /var/lib/waka-browser",
  "&& sudo -n npm install --prefix /opt/waka-browser --no-audit --no-fund --no-save playwright-core@1.64.0",
  "&& sudo -n env PLAYWRIGHT_BROWSERS_PATH=/opt/waka-browser/browsers",
  "/opt/waka-browser/node_modules/.bin/playwright-core install --with-deps --only-shell chromium",
  `&& printf %s ${Buffer.from(BROWSER_DRIVER).toString("base64")} | base64 -d | sudo -n tee /opt/waka-browser/driver.mjs >/dev/null`,
].join(" ");
async function installWorkspacePackages(sandbox: Pick<SandboxSession, "run">) {
  const result = await sandbox.run({
    command: [
      "sudo -n apt-get update -qq && sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends s3fs",
      "python3-openpyxl python3-xlsxwriter python3-docx python3-pip python3-pil python3-typing-extensions python3-pypdf python3-reportlab",
      "libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui fonts-noto-cjk fonts-liberation",
      "python3-venv python3-defusedxml python3-lxml python3-pandas python3-tabulate python3-xlrd",
      "qpdf pdftk-java tesseract-ocr-eng tesseract-ocr-chi-sim ocrmypdf",
      "python3-pymupdf python3-fitz python3-zxing-cpp",
      "pandoc poppler-utils ghostscript ffmpeg imagemagick && sudo -n apt-get clean",
      // Ubuntu does not package python-pptx. Keep its wheel in the local site directory, alongside distro-managed dependencies.
      "&& echo 'python-pptx==1.0.2 --hash=sha256:160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba'",
      "| sudo -n /usr/bin/python3 -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: --no-deps --require-hashes",
      `--target "$(/usr/bin/python3 -c 'import sysconfig; print(sysconfig.get_path("purelib", "posix_local"))')" -r /dev/stdin`,
      // Keep pip-managed packages out of the distribution's Python installation.
      "&& sudo -n /usr/bin/python3 -m venv --system-site-packages /opt/waka-office/python",
      "&& sudo -n /opt/waka-office/python/bin/pip install --disable-pip-version-check --no-cache-dir --only-binary=:all:",
      // The headless OpenCV wheel needs numpy>=2, which the distribution's numpy (also used by pandas) satisfies.
      // Ubuntu's python3-opencv would add about 780 MB of GUI and contrib dependencies.
      "markitdown[xlsx]==0.1.10 pdfplumber==0.11.11 pypdfium2==5.15.2 pdf2image==1.17.1 pytesseract==0.3.13 opencv-python-headless==4.14.0.94",
      `&& printf '%s\\n' '#!/bin/sh' 'exec /opt/waka-office/python/bin/python3 "$@"' | sudo -n tee /usr/local/bin/python3 >/dev/null`,
      "&& sudo -n chmod 755 /usr/local/bin/python3 && sudo -n ln -sf /usr/local/bin/python3 /usr/local/bin/python",
      "&& sudo -n ln -sf /opt/waka-office/python/bin/markitdown /usr/local/bin/markitdown",
      // Both CommonJS and ES modules resolve from scripts in any workspace or loaded skill directory.
      "&& sudo -n npm install --prefix /opt/waka-office --no-audit --no-fund --no-save",
      "docx@9.16.2 pptxgenjs@4.0.1 react-icons@5.7.0 react@19.3.1 react-dom@19.3.1 sharp@0.35.6 pdf-lib@1.17.1 pdfjs-dist@6.5.438",
      "&& sudo -n ln -s /opt/waka-office/node_modules /node_modules",
      "&& sudo -n npm install --global --no-audit --no-fund pnpm@12.25.1 yarn@1.22.22 bun@1.4.5",
      "&&", BROWSER_INSTALL,
    ].join(" "),
  });
  if (result.exitCode !== 0) throw new Error("Could not prepare the workspace sandbox: " + result.stderr);
}

export async function prepareWorkspaceSandbox(sandbox: Pick<SandboxSession, "run">) {
  try {
    await installWorkspacePackages(sandbox);
  } catch (error) {
    logEvent("sandbox.failed", { reason: "prepare_failed" }, "ERROR");
    throw error;
  }
}

export const environment = process.env.VERCEL
  ? VercelSandbox.environment({ image: VERCEL_WORKSPACE_IMAGE, prepare: prepareWorkspaceSandbox })
  : DockerSandbox.environment({
      prepare: process.env.WAKA_E2E_BASE_SANDBOX === "1" ? undefined : prepareWorkspaceSandbox,
    });

export default defineSandbox(async ({ session }) => {
  try {
    return await environment.open();
  } catch (error) {
    const orgId = session.auth.current?.attributes.orgId;
    logEvent("sandbox.failed", { org_id: typeof orgId === "string" ? orgId : undefined, reason: "open_failed" }, "ERROR");
    throw error;
  }
});
