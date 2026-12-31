import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { GET as clientMetadata } from "../app/oauth/mcp-client/route";
import { proxy } from "../proxy";
import { docHostname } from "./api/doc-hostname";
import { previousAppHosts } from "./previous-hosts";

const env = { BETTER_AUTH_URL: "https://new.example.com", WAKA_PREVIOUS_APP_HOSTS: " OLD.example.org , www.old.example.org,, new.example.com" };
const old = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) => proxy(new NextRequest("https://old.example.org" + path, init));

test("only other valid hosts count as previous", () => {
  assert.deepEqual([...previousAppHosts(env)], ["old.example.org", "www.old.example.org"]);
  for (const value of [undefined, "", " , ", "new.example.com", "NEW.example.com:443"]) {
    assert.equal(previousAppHosts({ ...env, WAKA_PREVIOUS_APP_HOSTS: value }).size, 0);
  }
  for (const name of ["old.example.org", "docs.old.example.org"]) assert.equal(docHostname(name, env), null);
  assert.equal(docHostname("example.org", env), "example.org");
});

test("a page opened on a previous host moves to the same address on the current one", async (t) => {
  t.mock.property(process, "env", { ...process.env, ...env });
  for (const path of ["/", "/chat", "/p/id", "/zh/pricing", "/connector/callback", "/apiary", "/robots.txt", "//other.example/x"]) {
    const response = await old(path);
    assert.equal(response.status, 308, path);
    assert.equal(response.headers.get("location"), "https://new.example.com" + path);
    assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  }
  const query = "?token=a%2Fb&x=1+2";
  const invited = await old("/join" + query, { method: "HEAD" });
  assert.equal(invited.headers.get("location"), "https://new.example.com/join" + query);
  assert.equal(invited.headers.get("cache-control"), "no-store");
  const forwarded = await proxy(new NextRequest("https://internal/chat", { headers: { "x-forwarded-host": "www.old.example.org, proxy.test" } }));
  assert.equal(forwarded.headers.get("location"), "https://new.example.com/chat");
});

test("addresses other systems call keep answering on a previous host", async (t) => {
  t.mock.property(process, "env", { ...process.env, ...env });
  for (const path of ["/api/auth/session", "/api/auth/stripe/webhook", "/eve/v1/slack", "/eve/v1/events/id", "/oauth/mcp-client", "/.well-known/assetlinks.json"]) {
    for (const method of ["GET", "POST"]) assert.equal((await old(path, { method })).headers.get("x-middleware-next"), "1", `${method} ${path}`);
  }
  assert.equal((await old("/chat", { method: "POST" })).headers.get("x-middleware-next"), "1");
  const callback = await old("/api/connector-oauth/callback?code=a%2Bb&state=c");
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get("location")!, /\/v1\/oauth\/callback\?code=a%2Bb&state=c$/);
});

test("Slack's browser steps continue on the current host, where the sign-in cookie is", async (t) => {
  t.mock.property(process, "env", { ...process.env, ...env });
  for (const path of ["/api/slack/install", "/api/slack/oauth/callback?code=a%2Bb&state=c", "/api/auth/callback/slack?code=a&state=b"]) {
    assert.equal((await old(path)).headers.get("location"), "https://new.example.com" + path);
    assert.equal((await old(path, { method: "POST" })).headers.get("x-middleware-next"), "1");
  }
});

test("a file or site link someone clicks moves, and a client that fetches it does not", async (t) => {
  t.mock.property(process, "env", { ...process.env, ...env });
  for (const path of ["/api/orgs/1/files/hash/a%20b.pdf?x=1", "/api/sites/id/open"]) {
    const clicked = await old(path, { headers: { "sec-fetch-mode": "navigate" } });
    assert.equal(clicked.headers.get("location"), "https://new.example.com" + path);
    assert.deepEqual([clicked.headers.get("cache-control"), clicked.headers.get("vary")], ["no-store", "Sec-Fetch-Mode"]);
    for (const mode of [undefined, "cors", "no-cors"]) assert.equal((await old(path, { headers: mode ? { "sec-fetch-mode": mode } : {} })).headers.get("x-middleware-next"), "1");
  }
  assert.equal((await old("/api/orgs/1/docs", { headers: { "sec-fetch-mode": "navigate" } })).headers.get("x-middleware-next"), "1");
});

test("a previous host keeps the client identity that MCP servers know it by", async (t) => {
  t.mock.property(process, "env", { ...process.env, ...env });
  const id = async (host: string) => (await clientMetadata(new Request(`https://${host}/oauth/mcp-client`)).json()).client_id;
  assert.equal(await id("old.example.org"), "https://old.example.org/oauth/mcp-client");
  for (const host of ["new.example.com", "other.example"]) assert.equal(await id(host), "https://new.example.com/oauth/mcp-client");
});

test("nothing moves on the current host, or when no previous host is set", async (t) => {
  t.mock.property(process, "env", { ...process.env, ...env });
  assert.equal((await proxy(new NextRequest("https://new.example.com/chat"))).headers.get("x-middleware-next"), "1");
  delete process.env.WAKA_PREVIOUS_APP_HOSTS;
  assert.equal((await old("/chat")).headers.get("x-middleware-next"), "1");
});
