import { createRequire } from "node:module";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pngSize } from "../everyday/artifacts";
import { digest } from "../user-cases/live-files";

// Use the snapshot's own scripts. Only the two pinned reader assets can load.
export async function renderChart(html: string, origin: string) {
  if (new URL(origin).hostname !== "127.0.0.1") throw new Error("Expected a local reader origin");
  const { firefox } = createRequire(resolve("package.json"))("playwright-core") as typeof import("playwright-core");
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.href === origin + "/") return route.fulfill({ contentType: "text/html", body: html });
      if (url.origin === origin && /^\/docs-runtime\/v1\/(ui\.js|mermaid\.min\.js)$/.test(url.pathname))
        return route.fulfill({ contentType: "application/javascript", body: await readFile("public" + url.pathname) });
      return route.abort();
    });
    await page.goto(origin);
    const chart = page.locator(".doc-diagram").first();
    if (!await chart.count()) return;
    await page.locator(".doc-diagram[data-rendered]").first().waitFor({ timeout: 10000 });
    if (await chart.getAttribute("data-rendered") !== "true" || !await chart.locator("svg").count()) return;
    const bytes = await chart.screenshot({ timeout: 10000 });
    const size = pngSize(bytes);
    if (size.width < 200 || size.height < 100) return;
    const folder = ".eve/workflow-charts";
    await mkdir(folder, { recursive: true });
    await writeFile(folder + "/" + digest(bytes) + ".png", bytes);
    return bytes;
  } finally { await browser.close(); }
}
