import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { mcpFetch } from "@waka/connector-client/mcp";
import { DOC_DATA_CSP, DOC_DATA_HEAD, readDocPdf, type DocSourceFormat } from "@waka/db";
import type { Browser, Route } from "playwright-core";

import { authBaseURL } from "../auth/origin";
import { docLiveData } from "./doc-data";

const PDF_ORIGIN = "https://doc-pdf.invalid";
const RUNTIME = "/docs-runtime/v1";
const RUNTIME_FILES = new Set(["ui.js", "mermaid.min.js"]);
const require = createRequire(import.meta.url);
const MAX_IMAGE_REQUESTS = 64;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_CONCURRENT_EXPORTS = 2;
let exportsInProgress = 0;
let serverlessExecutable: Promise<string> | undefined;

export function exportDocPdf(input: Parameters<typeof readDocPdf>[0], signal?: AbortSignal) {
  return readDocPdf(input, (html, format) => renderDocPdf(html, format, authBaseURL(), signal),
    async found => (await docLiveData(found, true))?.sources ?? null);
}

/** Render a verified publication with its print stylesheet. The browser receives only routed assets. */
async function renderDocPdf(snapshot: Uint8Array, format: DocSourceFormat, readerOrigin: string, signal?: AbortSignal): Promise<Buffer> {
  if (exportsInProgress >= MAX_CONCURRENT_EXPORTS) throw new Error("doc_pdf_busy");
  const deadline = AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])]);
  let browser: Browser | undefined;
  const close = () => { void browser?.close().catch(() => undefined); };
  exportsInProgress++;
  try {
    deadline.throwIfAborted();
    browser = await launchBrowser();
    deadline.addEventListener("abort", close, { once: true });
    deadline.throwIfAborted();
    const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
    const page = await context.newPage();
    if (format === "html") {
      // Intercept popups too. Never pass interactive content to the Markdown HTTPS image loader.
      await context.route("**/*", interactivePdfRoute(snapshot));
    } else {
      await page.route("**/*", pdfAssets(snapshot, readerOrigin, deadline));
    }
    await page.goto(`${PDF_ORIGIN}/`, { waitUntil: "domcontentloaded" });
    await page.emulateMedia({ media: "print" });
    await page.evaluate(async (origin) => {
      for (const link of document.querySelectorAll<HTMLAnchorElement>("a.doc-attachment-link[href^='/api/docs/']")) {
        link.href = new URL(link.getAttribute("href")!, origin).href;
      }
      const images = Array.from(document.images, (image) => {
        image.loading = "eager";
        return image.decode();
      });
      await Promise.allSettled([...images, document.fonts.ready]);
    }, readerOrigin);
    if (format === "html") {
      await page.waitForTimeout(250);
    } else await page.waitForFunction(
      () => !("mermaid" in window) || !document.querySelector(".doc-diagram:not([data-rendered])"),
      undefined,
      { timeout: 5_000 },
    ).catch((error) => {
      if (error.name !== "TimeoutError") throw error;
    });
    return await page.pdf({
      format: "A4",
      printBackground: true,
      margin: { top: "14mm", right: "14mm", bottom: "14mm", left: "14mm" },
    });
  } finally {
    deadline.removeEventListener("abort", close);
    await browser?.close().catch(() => undefined);
    exportsInProgress--;
  }
}

async function launchBrowser() {
  let executablePath = process.env.CHROME_PATH?.trim() || [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find(existsSync);
  const args = ["--host-resolver-rules=MAP * ~NOTFOUND"];
  if (process.env.VERCEL === "1") {
    const { default: serverless } = await import("@sparticuz/chromium");
    serverless.setGraphicsMode = false;
    serverlessExecutable ??= serverless.executablePath().catch((error) => {
      serverlessExecutable = undefined;
      throw error;
    });
    executablePath = await serverlessExecutable;
    args.push(...serverless.args.filter((arg) => !["--allow-running-insecure-content", "--disable-web-security"].includes(arg)));
  }
  const env = Object.fromEntries(
    ["PATH", "HOME", "TMPDIR", "FONTCONFIG_PATH", "LD_LIBRARY_PATH"]
      .filter((key) => process.env[key] !== undefined)
      .map((key) => [key, process.env[key]!]),
  );
  // Channel code loads this file in functions that ship without Playwright's own files. Only an export needs them.
  const { chromium } = await import("playwright-core");
  return chromium.launch({ executablePath, args, env, headless: true, timeout: 30_000 });
}

const FONT_PACKAGE = "@fontsource-variable/noto-sans-sc";

export function resolveFontCssPath(
  cwd = process.cwd(),
  resolveModule: (id: string) => unknown = (id) => require.resolve(id),
): string | undefined {
  for (const candidate of [
    join(cwd, "node_modules", FONT_PACKAGE, "index.css"),
    join(cwd, "apps", "web", "node_modules", FONT_PACKAGE, "index.css"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    const resolved = resolveModule(`${FONT_PACKAGE}/index.css`);
    return typeof resolved === "string" && existsSync(resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

export function interactivePdfRoute(snapshot: Uint8Array) {
  let served = false;
  // The snapshot of a live Doc carries the policy this rule needs. Its scripts run with rows on our own server.
  const live = Buffer.from(snapshot).includes(DOC_DATA_HEAD.slice(DOC_DATA_HEAD.indexOf("</script>")));
  return async (route: Route) => {
    const request = route.request();
    if (served || request.method() !== "GET" || request.resourceType() !== "document" || request.url() !== `${PDF_ORIGIN}/`) {
      return route.abort();
    }
    served = true;
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      headers: {
        "content-security-policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'" + (live ? "; " + DOC_DATA_CSP : ""),
      },
      body: Buffer.from(snapshot),
    });
  };
}

function pdfAssets(snapshot: Uint8Array, readerOrigin: string, signal: AbortSignal) {
  const html = new TextDecoder().decode(snapshot)
    .replace('<meta charset="utf-8">', '<meta charset="utf-8"><link rel="stylesheet" href="/font.css">')
    .replace(/<script defer src="[^"]*\/docs-runtime\/v1\/(ui\.js|mermaid\.min\.js)"><\/script>/g, '<script defer src="/docs-runtime/v1/$1"></script>');
  const csp = [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src ${PDF_ORIGIN}${RUNTIME}/ui.js ${PDF_ORIGIN}${RUNTIME}/mermaid.min.js`,
    `style-src 'unsafe-inline' ${PDF_ORIGIN}`,
    "img-src data: https:",
    `font-src data: ${PDF_ORIGIN}`,
    "base-uri 'none'",
  ].join("; ");
  // The public HTTPS transport checks resolved addresses and bounds each response.
  const fetchImage = mcpFetch({ signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]), timeoutMs: 4_000 });
  let imageRequests = 0;
  let remainingImageBytes = MAX_IMAGE_BYTES;
  const reserveImageBytes = (bytes: number) => {
    if (bytes > remainingImageBytes) return false;
    remainingImageBytes -= bytes;
    return true;
  };
  const images = new Map<string, Promise<{ contentType: string; body: Buffer } | undefined>>();

  return async (route: Route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== "GET") return await route.abort();
      if (url.origin === PDF_ORIGIN) {
        if (request.resourceType() === "document" && url.pathname === "/") {
          return await route.fulfill({ contentType: "text/html; charset=utf-8", headers: { "content-security-policy": csp }, body: html });
        }
        const script = url.pathname.slice(RUNTIME.length + 1);
        if (request.resourceType() === "script" && url.pathname.startsWith(RUNTIME + "/") && RUNTIME_FILES.has(script)) {
          const local = join(process.cwd(), "public", RUNTIME, script);
          if (existsSync(local)) return await route.fulfill({ contentType: "text/javascript", body: await readFile(local) });
          // The hosted Eve service has its own bundle. The web service owns these pinned assets.
          const response = await fetch(new URL(`${RUNTIME}/${script}`, readerOrigin), { redirect: "error", signal });
          if (!response.ok) return await route.abort();
          return await route.fulfill({ contentType: "text/javascript", body: Buffer.from(await response.arrayBuffer()) });
        }
        if (request.resourceType() === "stylesheet" && url.pathname === "/font.css") {
          const fontCss = resolveFontCssPath();
          if (!fontCss) return await route.abort();
          const css = await readFile(fontCss, "utf8");
          return await route.fulfill({ contentType: "text/css", body: css.replaceAll("Noto Sans SC Variable", "Noto Sans CJK SC") });
        }
        const font = /^\/files\/(noto-sans-sc-[\w-]+\.woff2)$/.exec(url.pathname)?.[1];
        if (request.resourceType() === "font" && font) {
          const fontCss = resolveFontCssPath();
          const fontFile = fontCss ? join(dirname(fontCss), "files", font) : undefined;
          if (!fontFile || !existsSync(fontFile)) return await route.abort();
          return await route.fulfill({ contentType: "font/woff2", headers: { "access-control-allow-origin": "*" }, body: await readFile(fontFile) });
        }
      } else if (request.resourceType() === "image" && url.protocol === "https:") {
        let asset = images.get(url.href);
        if (!asset && imageRequests < MAX_IMAGE_REQUESTS && remainingImageBytes > 0) {
          imageRequests++;
          asset = loadImage(url, fetchImage, reserveImageBytes).catch(() => undefined);
          images.set(url.href, asset);
        }
        const image = await asset;
        if (image) return await route.fulfill(image);
      }
      return await route.abort();
    } catch {
      return route.abort().catch(() => undefined);
    }
  };
}

async function loadImage(url: URL, fetchImage: typeof fetch, reserveBytes: (bytes: number) => boolean) {
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== "https:" || url.username || url.password) return;
    const response = await fetchImage(url, {
      redirect: "manual",
      headers: { accept: "image/*" },
    });
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
    if (response.ok && response.body && contentType?.startsWith("image/")) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return { contentType, body: Buffer.concat(chunks) };
        if (!reserveBytes(value.byteLength)) {
          await reader.cancel();
          return;
        }
        chunks.push(value);
      }
    }
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return;
    url = new URL(location, url);
  }
}
