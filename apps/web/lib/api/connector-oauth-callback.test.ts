import assert from "node:assert/strict";
import { it } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../../proxy";

it("forwards success, cancellation, and provider-specific parameters without rebuilding the query", async () => {
  const connectorOrigin = (process.env.OOMOL_CONNECTOR_BASE_URL?.trim() || "https://connector.oomol.com").replace(/\/+$/, "");
  for (const query of [
    "?code=test%2Bvalue&state=a+b%20c&scope=read%3Auser&realmId=123&hmac=a%2fb&repeat=1&repeat=2&empty=",
    "?error=access_denied&error_description=User+cancelled&state=cancel%2Bstate",
    "?code=abc&state=def&returnUri=https%3A%2F%2Fattacker.example&redirect_uri=https%3A%2F%2Fattacker.example",
    "",
  ]) {
    const response = await proxy(new NextRequest(`https://waka.example/api/connector-oauth/callback${query}`));
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), `${connectorOrigin}/v1/oauth/callback${query}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.has("set-cookie"), false);
    assert.equal(await response.text(), "");
  }
});

it("supports HEAD without a body and rejects POST without redirecting", async () => {
  const url = "https://waka.example/api/connector-oauth/callback?code=test&state=state";
  const head = await proxy(new NextRequest(url, { method: "HEAD" }));
  assert.equal(head.status, 302);
  assert.equal(head.headers.get("location"), (await proxy(new NextRequest(url))).headers.get("location"));
  assert.equal(await head.text(), "");
  const post = await proxy(new NextRequest(url, { method: "POST" }));
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  assert.equal(post.headers.has("location"), false);
});

it("keeps Microsoft's answer to an approval link instead of forwarding it", async () => {
  const base = "https://waka.example/api/connector-oauth/callback?state=waka-admin-approval";
  for (const [query, path] of [["&admin_consent=True&tenant=any", "/connect/admin-approval?approved=1"], ["&error=access_denied", "/connect/admin-approval"]]) {
    const location = new URL((await proxy(new NextRequest(base + query))).headers.get("location")!);
    assert.equal(location.origin, new URL(process.env.BETTER_AUTH_URL ?? "http://localhost:3000").origin);
    assert.equal(location.pathname + location.search, path);
  }
});
