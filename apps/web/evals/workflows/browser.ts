import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Page, Request as BrowserRequest } from "playwright-core";
import { route } from "../user-cases/storage";
import type { Web } from "../user-cases/fixture";
import { api } from "../everyday/fixture";
import { bundle } from "./bundle";

type Intercept = (req: BrowserRequest, url: URL, next: () => Promise<Response>) => Promise<Response>;
type Options = { host?: string; setup?: boolean; reader?: string; intercept?: Intercept; token?: string };
type Surface = typeof window & { surface: { ready(): Promise<boolean | undefined>; render(org: string, setup: boolean): void; drain(): Promise<void> } };
const directory = resolve("package.json");

export async function browser(web: Web, options: Options, run: (ui: {
  page: Page; switchTeam(web: Web): Promise<void>; drain(): Promise<void>; send(text: string): Promise<void>;
  stop(): Promise<void>; pick(name: string, size?: number): Promise<void>;
}) => Promise<void>) {
  const { firefox } = createRequire(directory)("playwright-core") as typeof import("playwright-core");
  if (!existsSync(firefox.executablePath())) throw new Error("Missing pinned Playwright Firefox runtime");
  const { host, setup = false, reader, intercept, token = "" } = options;
  const js = await bundle(host);
  const engine = await firefox.launch({ headless: true });
  const origin = reader ? "http://127.0.0.1:3178" : "http://localhost:3177";
  let active = web;
  const faults: string[] = [];
  try {
    const context = await engine.newContext({ serviceWorkers: "block", locale: "en-US" });
    context.setDefaultTimeout(12000);
    const [name, value] = web.cookie.split(";")[0].split("=");
    await context.addCookies([{ name, value, url: origin }]);
    const page = await context.newPage();
    page.on("pageerror", e => faults.push("page " + e.name + " " + e.message));
    await context.route("**/*", async r => {
      const req = r.request(), url = new URL(req.url()), path = url.pathname;
      if (url.origin === host && url.hostname === "127.0.0.1") {
        if (reader) faults.push("public reader SDK traffic");
        return r.continue();
      }
      if (url.origin !== origin) {
        faults.push("forbidden browser request");
        return r.abort();
      }
      if (path === "/client.js") return r.fulfill({ contentType: "text/javascript", body: js });
      if (path === "/chat" || (reader && path === "/p/" + reader)) return r.fulfill({ contentType: "text/html",
        body: '<!doctype html><html lang="en"' + (reader ? ' data-public-docs="true"' : "") +
          '><body><div id="root"></div><script src="/client.js"></script></body></html>' });
      const who = active;
      async function next() {
        if (reader && path.startsWith("/api/auth/")) faults.push("public session access");
        if (path === "/api/auth/get-session") return Response.json({ user: { id: who.actor.userId, email: who.actor.userId + "@example.test" } });
        if (reader && path === "/api/docs/" + reader) return route("docs/[docId]", { docId: reader }, "");
        if (reader && path === "/p/" + reader + "/raw") return new Response("<p>Published</p>", { headers: { "content-type": "text/html" } });
        const prefix = "/api/orgs/" + who.actor.orgId + "/";
        if (path === prefix + "uploads") return route("orgs/[orgId]/uploads", { orgId: who.actor.orgId }, who.cookie, {
          method: req.method(), query: url.search, body: new Uint8Array(req.postDataBuffer() ?? []),
          headers: { "content-type": "application/octet-stream" },
        });
        if (path.startsWith(prefix) && ["skills", "skill-commands", "setup"].includes(path.slice(prefix.length)))
          return api(who, path.slice(prefix.length), "GET", undefined, {}, url.search);
        if (path === "/eve/v1/web") {
          if (req.method() === "GET" && !url.search) {
            const history = await who.history();
            if (!history.messages.length) history.messages.push({ id: "intro", role: "assistant", parts: [{ type: "text", text: "Welcome" }] });
            return Response.json(history);
          }
          return who.request(url.search, { method: req.method(), body: req.postData(), headers: { "content-type": "application/json" } });
        }
        return new Response(null, { status: 404 });
      }
      try {
        const response = await (intercept ? intercept(req, url, next) : next());
        const body = Buffer.from(await response.arrayBuffer());
        await r.fulfill({ status: response.status, contentType: response.headers.get("content-type") ?? "application/json", body });
      } catch (error) {
        if (!req.failure() && !page.isClosed()) faults.push(req.method() + " " + path + " " + (error instanceof Error ? error.name + " " + error.message : "transport"));
        await r.abort().catch(() => {});
      }
    });
    async function switchTeam(who: Web) {
      active = who;
      const ready = await page.evaluate(() => (window as Surface).surface.ready());
      if (!reader && ready !== Boolean(host)) throw new Error("Unexpected analytics configuration");
      await page.evaluate(([org, setup]) => (window as Surface).surface.render(org, setup), [who.actor.orgId, setup] as const);
      if (!reader) await page.locator("main form textarea").waitFor();
    }
    const drain = async () => {
      // The public reader never initializes an SDK. Its frame has its own readiness check.
      if (reader) return;
      await page.evaluate(() => (window as Surface).surface.drain());
      await page.waitForLoadState("networkidle");
    };
    await page.goto(origin + (reader ? "/p/" + reader : "/chat") + "?token=" + token);
    await switchTeam(web);
    await run({ page, switchTeam, drain,
      async send(text) {
        await page.locator("main form textarea").fill(text);
        await page.getByRole("button", { name: "Send", exact: true }).click();
      },
      async stop() { await page.getByRole("button", { name: "Stop", exact: true }).click(); },
      async pick(name, size = 16) {
        await page.locator('main input[type="file"]').setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.alloc(size, 65) });
      },
    });
    await drain();
    if (faults.length) throw new Error("Browser faults: " + [...new Set(faults)].join(", "));
    await context.close();
  } finally { await engine.close(); }
}
