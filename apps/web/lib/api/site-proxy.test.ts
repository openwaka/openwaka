import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, legacySiteUrl, siteUrl, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { config, proxy } from "../../proxy";
import { docHostname } from "./doc-hostname";
import { docDeleteResponse, docManageResponse } from "./docs-api";
import { testSite } from "./site-fixture";
import { routeSite } from "./site-proxy";
import { publishSite } from "./sites";

after(() => db.$client.end());

const domain = "sites.example.org", app = "https://app.example.net";
const previous = "old.example.org";
const env = { WAKA_SITES_DOMAIN: domain, WAKA_DOCS_PUBLIC_ORIGIN: "https://" + domain, BETTER_AUTH_URL: app };
const visit = (origin: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  proxy(new NextRequest(origin + path, { headers: { host: new URL(origin).host, ...headers }, ...(body !== undefined && { method: "POST", body }) }));

async function team(t: TestContext) {
  const organizationId = await makeTestOrg(), userId = await makeTestUser();
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers([userId]); });
  await makeTestMember(organizationId, userId);
  t.mock.property(process, "env", { ...process.env, ...env });
  return { organizationId, userId };
}

async function live(t: TestContext, actor?: Awaited<ReturnType<typeof team>>) {
  const { organizationId, userId } = actor ?? await team(t);
  const id = randomUUID();
  await db.insert(tables.doc).values({ id, organizationId, createdByUserId: userId, title: "Portal", visibility: "specific" });
  await db.insert(tables.docVersion).values({ docId: id, number: 1, sourceFormat: "app", size: 1, sha256: "a".repeat(64), sourceSha256: "b".repeat(64) });
  return { id, origin: siteUrl(id), upstream: legacySiteUrl(id) };
}

test("publish, update, rollback and delete share one production alias across both addresses", async t => {
  const { organizationId, userId } = await team(t);
  const { publish, calls, actor, page, blobs } = await testSite(t, organizationId, userId);
  process.env.WAKA_SITES_DOMAIN = domain;
  const { doc: { id } } = await publish();
  const legacy = new URL(legacySiteUrl(id)).host, origin = siteUrl(id);
  const update = (expectedVersion: number) => publishSite({ docId: id, actor, blobs, files: [page], expectedVersion });
  await update(1);
  const request = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).includes("/v13/deployments") && init?.method === "POST") {
      await docManageResponse(actor, id, { title: "Renamed" });
    }
    return request(url, init);
  });
  await assert.rejects(update(2), /version_conflict/);
  assert.deepEqual(calls.rollbacks, ["build-2"]);
  assert.equal(calls.liveDeployment, "build-2");
  assert.deepEqual(calls.liveChecks, Array(3).fill([legacy, new URL(origin).host]).flat());
  assert.deepEqual(new Set(calls.trustedOrigins), new Set([origin]));
  assert.deepEqual(calls.aliases, [legacy, legacy, legacy]);
  await docDeleteResponse(actor, id, blobs);
  assert.deepEqual(calls.removed, ["api.vercel.com", "console.neon.tech"]);
  assert.equal((await visit(origin, "/api/auth/session")).status, 404);
});

test("the wildcard isolates unknown hosts and conflicting forwarding headers while the apex still serves Docs", async t => {
  const { origin } = await live(t);
  const host = new URL(origin).host;
  t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected upstream"));
  const docs = await visit(env.WAKA_DOCS_PUBLIC_ORIGIN, "/p/id", { cookie: "session=private" });
  assert.equal(docs.headers.get("x-middleware-next"), "1");
  assert.equal(docs.headers.has("x-middleware-request-cookie"), false);
  for (const candidate of ["missing", "nested." + host.split(".")[0], "z".repeat(25)]) {
    assert.equal((await visit("https://" + candidate + "." + domain, "/api/auth/session")).status, 404);
  }
  assert.equal((await visit(siteUrl(randomUUID()), "/")).status, 404);
  for (const [url, forwarded] of [[origin, "elsewhere.example"], [app, host], [origin, host + ", proxy"]]) {
    assert.equal((await visit(url, "/", { "x-forwarded-host": forwarded })).status, 400);
  }
  assert.equal((await visit(origin, "/", { origin: siteUrl(randomUUID()) }, "action")).status, 403);
  assert.equal((await visit(origin, "/api/auth/sign-in/email-otp", {}, "code")).status, 403);
});

test("only host-bound Site credentials cross the proxy and redirects stay on the same Site", async t => {
  const actor = await team(t);
  const { origin, upstream } = await live(t, actor);
  const other = await live(t, actor);
  const calls: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(url, init));
    const response = new Response(null, { status: 303, headers: { location: upstream + "/sign-in?next=%2F",
      "x-middleware-rewrite": app + "/api/auth", "access-control-allow-origin": "*" } });
    response.headers.append("set-cookie", "__Secure-neon-auth.session_token=token; Domain=example.org; Path=/x");
    response.headers.append("set-cookie", "__Secure-neon-auth.local.session_data=; Max-Age=0");
    response.headers.append("set-cookie", "session=bad; Domain=example.org");
    return response;
  });
  const response = await visit(origin, "/api/auth/sign-in/email-otp", { origin, authorization: "secret", "x-waka-user-id": "member",
    "x-vercel-oidc-token": "private", "x-forwarded-for": "untrusted", "x-waka-site-host": "other",
    cookie: "session=private; __Secure-neon-auth.session_token=bad; __Host-neon-auth.session_token=token" }, "code");
  assert.equal(response.status, 303);
  assert.equal(calls[0].url, upstream + "/api/auth/sign-in/email-otp");
  assert.equal(calls[0].headers.get("origin"), origin);
  assert.equal(calls[0].headers.get("cookie"), "__Secure-neon-auth.session_token=token");
  for (const h of ["authorization", "x-waka-user-id", "x-vercel-oidc-token", "host", "x-forwarded-host", "x-forwarded-for"]) {
    assert.equal(calls[0].headers.has(h), false);
  }
  assert.equal(calls[0].redirect, "manual");
  const rejected = await visit(other.origin, "/sign-in", { cookie: "console=private; __Secure-neon-auth.session_token=other" });
  assert.equal(calls[1].url, other.upstream + "/sign-in");
  assert.equal(calls[1].headers.has("cookie"), false);
  assert.equal(rejected.status, 502, "a redirect to the first Site must not escape the second");
  assert.equal(rejected.headers.has("set-cookie"), false);
  assert.equal(response.headers.get("location"), origin + "/sign-in?next=%2F");
  assert.equal(response.headers.has("x-middleware-rewrite"), false);
  assert.equal(response.headers.has("access-control-allow-origin"), false);
  assert.deepEqual(response.headers.getSetCookie(), [
    "__Host-neon-auth.session_token=token; Path=/; Secure; HttpOnly",
    "__Host-neon-auth.local.session_data=; Max-Age=0; Path=/; Secure; HttpOnly",
  ]);
});

test("Site assets, streaming responses, actions and file chunks reach only the fixed production host", async t => {
  const { origin, upstream } = await live(t);
  const calls: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(url, init));
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([42])); } }));
  });
  for (const path of ["/_next/static/app.js", "/_next/image?url=x", "/favicon.ico"]) {
    assert.ok(unstable_doesMiddlewareMatch({ config, url: origin + path }));
    const response = await visit(origin, path);
    assert.equal(calls.at(-1)?.url, upstream + path);
    const reader = response.body!.getReader();
    assert.equal((await reader.read()).value![0], 42);
    await reader.cancel();
  }
  const part = "x".repeat(3 * 1024 * 1024);
  await visit(origin, "/api/files?x=a%2fb&x=2", { origin, "x-file-part": "meta" }, part);
  assert.equal(calls.at(-1)?.url, upstream + "/api/files?x=a%2fb&x=2");
  assert.equal(calls.at(-1)?.headers.get("x-file-part"), "meta");
  assert.equal(await calls.at(-1)?.text(), part);
  await visit(origin, "//other.example/action", { origin, "next-action": "save", rsc: "1" }, "data");
  assert.equal(calls.at(-1)?.url, upstream + "//other.example/action");
  assert.equal(calls.at(-1)?.headers.get("origin"), upstream);
  assert.equal(calls.at(-1)?.headers.get("next-action"), "save");
  assert.equal(calls.at(-1)?.headers.get("rsc"), "1");
});

test("the handoff uses the signed browser host and a console POST cannot invoke an action", async t => {
  const { origin, upstream, id } = await live(t);
  const starter = await import("../../../../site-starter/lib/site-sso");
  const host = new URL(origin).host;
  const callback = app + "/api/sites/" + id + "/open";
  process.env.BETTER_AUTH_SECRET = randomUUID();
  let sent = new Headers();
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    sent = new Headers(init?.headers);
    sent.set("host", new URL(upstream).host);
    return new Response(null, { status: 303, headers: { location: callback, "set-cookie": "__Host-waka-site=abc; Secure; HttpOnly; Path=/" } });
  });
  const start = await visit(origin, starter.receiver, { "x-waka-site-host": "fake.example" });
  assert.equal(start.headers.get("location"), callback);
  const { siteSsoSecret } = await import("./site-sso-secret");
  const secret = siteSsoSecret(id)!;
  Object.assign(process.env, { WAKA_SSO_SECRET: secret, WAKA_SITE_ID: id });
  assert.equal(starter.siteHost(sent), host);
  const proof = starter.deployedSso(starter.siteHost(sent))!.proof("nonce");
  assert.ok(starter.siteSso(secret, id, origin).issue(proof, "user@example.org", "/"));
  assert.equal(starter.siteSso(secret, id, upstream).issue(proof, "user@example.org", "/"), null);
  sent.set("x-waka-site-host", "other.example");
  assert.equal(starter.siteHost(sent), new URL(upstream).host);
  for (const source of [app, "null"]) {
    const form = { origin: source, "content-type": "application/x-www-form-urlencoded" };
    const finish = await visit(origin, starter.receiver, form, "ticket=example");
    assert.equal(finish.headers.getSetCookie().length, 1);
    assert.equal((await visit(origin, starter.receiver, { ...form, "next-action": "save" }, "ticket")).status, 403);
    assert.equal((await visit(origin, "/other", form, "ticket")).status, 403);
  }
});

test("a reserved Site exposes only an empty health result and network errors never enter the console", async t => {
  const { organizationId, userId } = await team(t);
  const id = randomUUID(), origin = siteUrl(id);
  await db.insert(tables.doc).values({ id, organizationId, createdByUserId: userId, title: "Portal" });
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(url, init));
    if (requests.length > 1) throw new Error("private");
    return new Response("content", { headers: { "set-cookie": "__Host-waka-site=bad" } });
  });
  assert.equal((await visit(origin, "/")).status, 404);
  const probe = await visit(origin, "/sign-in", { cookie: "__Host-waka-site=secret" });
  assert.equal(probe.status, 200);
  assert.equal(await probe.text(), "");
  assert.equal(probe.headers.has("set-cookie"), false);
  assert.equal(requests[0].headers.has("cookie"), false);
  assert.equal((await visit(origin, "/sign-in")).status, 502);
  await db.insert(tables.docVersion).values({ docId: id, number: 1, sourceFormat: "html", size: 1, sha256: "a".repeat(64), sourceSha256: "b".repeat(64) });
  assert.equal((await visit(origin, "/sign-in")).status, 404);
  assert.equal(requests.length, 2);
});

test("old GET and HEAD links keep the exact path and query in either direction without caching", async t => {
  const { id, origin, upstream } = await live(t);
  const old = siteUrl(id, previous);
  process.env.WAKA_DOCS_PUBLIC_ORIGIN = "https://" + previous;
  process.env.WAKA_SITES_PREVIOUS_DOMAIN = " OLD.Example.org. ";
  const path = "/overview/?x=a%2fb&x=1+2&empty=";
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    calls.push(url.href);
    return new Response("live");
  });
  for (const [from, to] of [[old, origin], [origin, old]]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await proxy(new NextRequest(from + path, { method }));
      assert.equal(response.status, 307);
      assert.equal(response.headers.get("location"), to + path);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
    }
    assert.equal((await visit(from, "//other.example/a%2Fb")).headers.get("location"), to + "//other.example/a%2Fb");
    assert.equal(await (await visit(to, path)).text(), "live");
    const docs = await visit(process.env.WAKA_DOCS_PUBLIC_ORIGIN, "/p/id", { cookie: "session=private" });
    assert.equal(docs.headers.get("x-middleware-next"), "1");
    assert.equal(docs.headers.has("x-middleware-request-cookie"), false);
    [process.env.WAKA_SITES_DOMAIN, process.env.WAKA_SITES_PREVIOUS_DOMAIN] =
      [process.env.WAKA_SITES_PREVIOUS_DOMAIN, process.env.WAKA_SITES_DOMAIN];
  }
  assert.deepEqual(calls, [upstream + path, upstream + path]);
});

test("the previous wildcard rejects other labels, writes, conflicting hosts and custom Doc bindings", async t => {
  t.mock.property(process, "env", { ...process.env, ...env, WAKA_SITES_PREVIOUS_DOMAIN: previous });
  const old = siteUrl(randomUUID(), previous), host = new URL(old).host;
  assert.equal(docHostname("docs." + previous), null);
  for (const name of ["unknown", "x." + host.split(".")[0], "z".repeat(25), "0".repeat(25)]) {
    for (const path of ["/overview", "/favicon.ico", "/_next/static/a.js"]) {
      const url = "https://" + name + "." + previous + path;
      assert.ok(unstable_doesMiddlewareMatch({ config, url }));
      const response = await proxy(new NextRequest(url));
      assert.equal(response.status, 404);
      assert.equal(response.body, null);
    }
  }
  for (const method of ["POST", "PUT", "OPTIONS", "DELETE"]) {
    const response = await proxy(new NextRequest(old + "/api/waka/open", { method }));
    assert.equal(response.status, 404);
    assert.equal(response.body, null);
  }
  for (const [url, forwarded] of [[old, "elsewhere.example"], [app, host], [app, "proxy, " + host], [old, host + ", proxy"]]) {
    assert.equal((await visit(url, "/", { "x-forwarded-host": forwarded })).status, 400);
  }
});

test("only a distinct previous suffix with a current domain enables redirection", async t => {
  const { origin } = await live(t);
  t.mock.method(globalThis, "fetch", async () => new Response("live"));
  const old = new Request(siteUrl(randomUUID(), previous));
  for (const value of ["", " SITES.example.org. "]) {
    process.env.WAKA_SITES_PREVIOUS_DOMAIN = value;
    assert.equal(await routeSite(old), null);
    assert.equal((await visit("https://unknown." + domain, "/favicon.ico")).headers.get("x-middleware-next"), "1");
    assert.equal(await (await visit(origin, "/")).text(), "live");
  }
  process.env.WAKA_SITES_PREVIOUS_DOMAIN = "*.example.org";
  await assert.rejects(routeSite(old), /WAKA_SITES_PREVIOUS_DOMAIN must be a bare DNS name/);
  process.env.WAKA_SITES_PREVIOUS_DOMAIN = previous;
  delete process.env.WAKA_SITES_DOMAIN;
  assert.equal(await routeSite(old), null);
  assert.equal(docHostname("docs." + previous), "docs." + previous);
});

test("console redirects leave both Site wildcards intact before Proxy runs", async t => {
  t.mock.property(process, "env", { ...process.env, ...env, WAKA_SITES_PREVIOUS_DOMAIN: previous });
  const { default: nextConfig } = await import("../../next.config");
  for (const path of ["/overview", "/orders/", "/docs/" + randomUUID()]) {
    for (const origin of [siteUrl(randomUUID()), siteUrl(randomUUID(), previous), "https://unknown." + previous]) {
      const response = await unstable_getResponseFromNextConfig({ url: origin + path, nextConfig });
      assert.equal(response.headers.get("location"), null);
    }
    assert.equal((await unstable_getResponseFromNextConfig({ url: app + path, nextConfig })).status, 308);
    const headers = { "x-forwarded-host": "proxy, unknown." + previous };
    assert.equal((await unstable_getResponseFromNextConfig({ url: app + path, nextConfig, headers })).headers.get("location"), null);
  }
  assert.equal((await unstable_getResponseFromNextConfig({ url: app + "/orders", nextConfig })).headers.get("location"), null);
  assert.equal((await unstable_getResponseFromNextConfig({ url: env.WAKA_DOCS_PUBLIC_ORIGIN + "/p/id/", nextConfig })).status, 308);
});

test("only immutable public Site assets are cacheable, without credentials or response cookies", async t => {
  const { origin } = await live(t);
  const policy = "public, max-age=31536000, immutable";
  let status = 200, cache = policy;
  let sent = new Headers();
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    sent = new Headers(init?.headers);
    return new Response(null, { status, headers: { "cache-control": cache, "set-cookie": "__Secure-neon-auth.session_token=value" } });
  });
  const asset = "/_next/static/chunks/abc.js";
  const headers = { host: new URL(origin).host, origin, cookie: "__Host-neon-auth.session_token=test" };
  const read = (path: string, method = "GET") => proxy(new NextRequest(origin + path, { headers, method }));
  for (const method of ["GET", "HEAD"]) {
    const response = await read(asset, method);
    assert.equal(response.headers.get("cache-control"), policy);
    assert.equal(response.headers.has("set-cookie"), false);
    assert.equal(sent.has("cookie"), false);
  }
  for (const path of ["/account", "/api/files?id=x", "/sign-in", "/_next/static-other/test.js"]) {
    assert.equal((await read(path)).headers.get("cache-control"), "private, no-store");
  }
  assert.equal((await read(asset, "POST")).headers.get("cache-control"), "private, no-store");
  status = 404;
  assert.equal((await read(asset)).headers.get("cache-control"), "private, no-store");
  status = 200;
  for (cache of ["public", "immutable", "private, immutable", "public, immutable, no-store"]) {
    assert.equal((await read(asset)).headers.get("cache-control"), "private, no-store");
  }
});
