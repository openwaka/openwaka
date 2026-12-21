import assert from "node:assert/strict";
import { test } from "node:test";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { config, proxy } from "../proxy";
import { docsPublicHost, docsPublicOrigin, docUrl, isDocsPublicHost } from "./docs-origin";

const primaryOrigin = "https://openwaka.com";
const publicOrigin = "https://openwaka.ai";
const env = { BETTER_AUTH_URL: primaryOrigin, WAKA_DOCS_PUBLIC_ORIGIN: publicOrigin };

test("the separate reader requires a valid HTTP(S) host distinct from the app", () => {
  assert.equal(docsPublicOrigin({}), null);
  assert.equal(docsPublicHost({}), null);
  assert.equal(docsPublicOrigin({ ...env, WAKA_DOCS_PUBLIC_ORIGIN: " https://OpenWaka.AI:443/path?q#h " }), publicOrigin);
  assert.equal(docsPublicOrigin({ NEXT_PUBLIC_WAKA_DOCS_PUBLIC_ORIGIN: publicOrigin + "/" }), publicOrigin);
  assert.equal(docsPublicOrigin({ ...env, NEXT_PUBLIC_WAKA_DOCS_PUBLIC_ORIGIN: "https://other.test" }), publicOrigin);
  for (const value of ["", " ", "bad url", "file:///tmp", primaryOrigin + "/", "http://openwaka.com"]) {
    assert.equal(docsPublicOrigin({ ...env, WAKA_DOCS_PUBLIC_ORIGIN: value }), null);
  }
  assert.equal(docsPublicOrigin({ VERCEL_PROJECT_PRODUCTION_URL: "openwaka.ai", WAKA_DOCS_PUBLIC_ORIGIN: publicOrigin }), null);
});

test("the first forwarded host wins, with an exact host and port match", () => {
  assert.equal(docsPublicHost(env), "openwaka.ai");
  const forwarded = new Headers({ host: "internal", "x-forwarded-host": "OPENWAKA.AI:443, proxy.test" });
  assert.ok(isDocsPublicHost(forwarded, env));
  // Next.js also keeps a raw header map on its Headers adapter.
  assert.ok(isDocsPublicHost(Object.assign(new Headers(forwarded), { headers: {} }), env));
  assert.ok(isDocsPublicHost(new Request(primaryOrigin, { headers: forwarded }), env));
  assert.ok(isDocsPublicHost(new Request(publicOrigin), env));
  assert.ok(!isDocsPublicHost(forwarded, {}));
  for (const host of ["openwaka.ai.example", "sub.openwaka.ai", "openwaka.ai:8080", "openwaka.com, openwaka.ai"]) {
    assert.ok(!isDocsPublicHost(new Headers({ "x-forwarded-host": host }), env));
  }
  const local = { WAKA_DOCS_PUBLIC_ORIGIN: "http://localhost:3001" };
  assert.equal(docsPublicHost(local), "localhost:3001");
  assert.ok(isDocsPublicHost(new Headers({ host: "localhost:3001" }), local));
  assert.ok(!isDocsPublicHost(new Headers({ host: "localhost:3000" }), local));
});

test("sharing follows saved visibility, keeps pinned versions on the primary host, and falls back to one host", () => {
  for (const visibility of ["team", "public"]) {
    const origin = visibility === "public" ? publicOrigin : primaryOrigin;
    assert.equal(docUrl("id", { visibility, primaryOrigin, publicOrigin }), origin + "/p/id");
    assert.equal(docUrl("a/b", { visibility, primaryOrigin, publicOrigin, version: 3 }), primaryOrigin + "/p/a%2Fb?version=3");
    assert.equal(docUrl("id", { visibility, primaryOrigin, publicOrigin: null }), primaryOrigin + "/p/id");
  }
});

test("the proxy skips static assets and intercepts workbench, reader, API and metadata requests", () => {
  for (const url of ["/_next/static/a.js", "/_next/image?url=x", "/brands/a.svg", "/docs-runtime/v1/ui.js",
    "/doc-reader/frame.js", "/solutions/a/cover.webp", "/favicon.ico", "/icon", "/apple-icon", "/opengraph-image"]) {
    assert.equal(unstable_doesMiddlewareMatch({ config, url }), false, url);
  }
  for (const url of ["/", "/playbooks", "/chat", "/p/id", "/p/id/manage", "/api/auth/session", "/robots.txt", "/sitemap.xml", "/eve/v1"]) {
    assert.equal(unstable_doesMiddlewareMatch({ config, url }), true, url);
  }
});

test("the share host serves only the reader and read APIs, and blocks crawling", async (t) => {
  t.mock.property(process, "env", { ...process.env, ...env });
  const request = (path: string) => new NextRequest(publicOrigin + path, { headers: { cookie: "member=1" } });
  for (const path of ["/", "/login", "/chat", "/pages", "/channels", "/billing", "/privacy", "/terms", "/zh", "/playbooks",
    "/api/auth/session", "/api/orgs/1/docs", "/api/connector-oauth/callback", "/eve/v1/x", "/p/id/manage", "/p/id/raw/other",
    "/api/docs/id/attachments/a/b", "/api/docs/id/history", "/sitemap.xml", "/docs/getting-started"]) {
    const query = "?x=a%2fb&x=1+2";
    const response = await proxy(request(path + query));
    assert.equal(response.status, 308, path);
    assert.equal(response.headers.get("location"), primaryOrigin + path + query);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal((await proxy(request("/"))).headers.get("cache-control"), "public, max-age=300");
  assert.equal((await proxy(request("/api/auth/session"))).headers.get("cache-control"), "no-store");
  for (const path of ["/p/id", "/p/id/raw", "/api/docs/id", "/api/docs/id/file", "/api/docs/id/pdf", "/api/docs/id/attachments/foo.xlsx"]) {
    const response = await proxy(request(path));
    assert.equal(response.headers.get("x-middleware-next"), "1", path);
    assert.equal(response.headers.has("x-middleware-request-cookie"), false);
    assert.equal(response.headers.has("set-cookie"), false);
  }
  const robots = await proxy(request("/robots.txt"));
  assert.equal(robots.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
  for (const path of ["/p/id", "/p/id/manage", "/robots.txt", "/api/auth/session", "/chat", "/billing/other"]) {
    assert.equal((await proxy(new NextRequest(primaryOrigin + path))).headers.get("x-middleware-next"), "1", path);
  }
  delete process.env.WAKA_DOCS_PUBLIC_ORIGIN;
  delete process.env.NEXT_PUBLIC_WAKA_DOCS_PUBLIC_ORIGIN;
  assert.equal((await proxy(request("/chat"))).headers.get("x-middleware-next"), "1");
  assert.match((await proxy(request("/"))).headers.get("x-middleware-rewrite") ?? "", /\/en\/?$/);
});
