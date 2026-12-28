import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServiceDetail } from "@waka/connector-client";

import { shopifyDetail } from "./api/shopify-oauth-fixture";
import { twitterDetail } from "./api/twitter-oauth-fixture";
import { deploymentOAuthApp, readConnectorOAuthApps, validateConnectorOAuthApps } from "./connector-oauth-apps";

const env = (apps: unknown) => ({ WAKA_CONNECTOR_OAUTH_APPS: typeof apps === "string" ? apps : JSON.stringify(apps) });

function detail(service: string, oauthClientConfig: Record<string, unknown> = {}, authTypes = ["oauth2"]): ServiceDetail {
  return {
    service, displayName: service, searchAliases: [], iconUrl: null, homepageUrl: null, categories: [], authTypes,
    apiKeyConfig: null, customCredentialConfig: null,
    oauthClientConfig: { service, configured: false, clientConfigPolicy: "user_required", ...oauthClientConfig },
  };
}

const permissions = {
  authorizationOptions: [
    { id: "orders:read", label: "Orders", required: true, defaultSelected: true },
    { id: "products:read", label: "Products", defaultSelected: true },
    { id: "orders:write", label: "Change orders", requires: ["orders:read"] },
  ],
};

test("without the setting the deployment provides no apps", () => {
  for (const value of [{}, { WAKA_CONNECTOR_OAUTH_APPS: "" }, { WAKA_CONNECTOR_OAUTH_APPS: "  \n" }]) {
    assert.equal(readConnectorOAuthApps(value).size, 0);
    assert.doesNotThrow(() => validateConnectorOAuthApps(value));
    assert.equal(deploymentOAuthApp(detail("bling"), value), null);
  }
});

test("reads one app per service and trims its credentials", () => {
  const apps = readConnectorOAuthApps(env({
    bling: { clientId: " bling-client ", clientSecret: " bling-fixture-value ", scopes: ["orders:read", "orders:read"] },
    other_erp: { clientId: "other-client", clientSecret: "other-fixture-value", extra: { environment: "production", regions: ["br"] }, secretExtra: { partnerKey: "partner-fixture" } },
  }));
  assert.deepEqual([...apps.keys()], ["bling", "other_erp"]);
  assert.deepEqual(apps.get("bling"), { clientId: "bling-client", clientSecret: "bling-fixture-value", scopes: ["orders:read"] });
  assert.deepEqual(apps.get("other_erp")?.extra, { environment: "production", regions: ["br"] });
});

test("a malformed setting is refused at startup with the service and field named, never a value", () => {
  const canary = "canary-fixture-value";
  const cases: [unknown, RegExp][] = [
    [`{"bling": {"clientId": "id", "clientSecret": "${canary}"`, /is not valid JSON/],
    [`{"bling": {"clientId": "id", "clientSecret": ${canary}}}`, /is not valid JSON/],
    [[{ clientId: "id", clientSecret: canary }], /must be a JSON object keyed by service ID/],
    [{ Bling: { clientId: "id", clientSecret: canary } }, /key "Bling", which is not a service ID/],
    [{ bling: canary }, /"bling" must be an object with clientId and clientSecret/],
    [{ bling: { clientId: "id", client_secret: canary } }, /"bling" has unknown field "client_secret"/],
    [{ bling: { clientId: "id" } }, /"bling"\.clientSecret must be a non-empty string/],
    [{ bling: { clientId: " ", clientSecret: canary } }, /"bling"\.clientId must be a non-empty string/],
    [{ bling: { clientId: "id", clientSecret: "x".repeat(4097) } }, /"bling"\.clientSecret must be a non-empty string/],
    [{ bling: { clientId: canary, clientSecret: "••••••••" } }, /"bling"\.clientSecret looks masked/],
    [{ bling: { clientId: "id", clientSecret: canary, scopes: "orders:read" } }, /"bling"\.scopes must be an array/],
    [{ bling: { clientId: "id", clientSecret: canary, scopes: ["orders read"] } }, /"bling"\.scopes must be an array/],
    [{ bling: { clientId: "id", clientSecret: canary, extra: { environment: 1 } } }, /"bling"\.extra must be an object of strings or string arrays/],
    [{ bling: { clientId: "id", clientSecret: canary, secretExtra: { partnerKey: [canary] } } }, /"bling"\.secretExtra must be an object of strings/],
  ];
  for (const [value, expected] of cases) {
    assert.throws(() => validateConnectorOAuthApps(env(value)), (error: Error) => {
      assert.match(error.message, /^WAKA_CONNECTOR_OAUTH_APPS /);
      assert.match(error.message, expected);
      assert.equal(error.message.includes(canary), false, error.message);
      return true;
    });
  }
});

test("the server does not start with a malformed setting", async () => {
  const previous = process.env.WAKA_CONNECTOR_OAUTH_APPS;
  process.env.WAKA_CONNECTOR_OAUTH_APPS = JSON.stringify({ bling: { clientId: "id" } });
  try {
    const { register } = await import("../instrumentation");
    await assert.rejects(register(), /WAKA_CONNECTOR_OAUTH_APPS "bling"\.clientSecret must be a non-empty string/);
  } finally {
    if (previous === undefined) delete process.env.WAKA_CONNECTOR_OAUTH_APPS;
    else process.env.WAKA_CONNECTOR_OAUTH_APPS = previous;
  }
});

test("an app is offered for a service only when it passes the catalog's field and permission rules", () => {
  const bling = detail("bling", permissions);
  const app = { clientId: "bling-client", clientSecret: "bling-fixture-value" };
  assert.deepEqual(deploymentOAuthApp(bling, env({ bling: app })), { ...app, scopes: ["orders:read", "products:read"] }, "the catalog's default permissions");
  assert.deepEqual(deploymentOAuthApp(bling, env({ bling: { ...app, scopes: ["orders:write", "orders:read"] } }))?.scopes, ["orders:write", "orders:read"]);
  for (const scopes of [[], ["products:read"], ["orders:write"], ["orders:read", "unknown"]]) {
    assert.equal(deploymentOAuthApp(bling, env({ bling: { ...app, scopes } })), null, JSON.stringify(scopes));
  }
  assert.equal(deploymentOAuthApp(detail("other_erp", permissions), env({ bling: app })), null, "another service's app");
  assert.equal(deploymentOAuthApp(detail("bling", permissions, ["api_key"]), env({ bling: app })), null, "no OAuth sign-in");
  assert.deepEqual(deploymentOAuthApp(detail("bling"), env({ bling: app })), app, "no declared permissions requests none");
  assert.equal(deploymentOAuthApp(detail("bling"), env({ bling: { ...app, scopes: ["orders:read"] } })), null, "undeclared permissions");

  const fields = detail("shopee_like", {
    clientConfigFields: [
      { key: "partnerKey", location: "secretExtra", required: true },
      { key: "environment", location: "extra", defaultValue: "production" },
      { key: "shop", location: "extra", connectOnly: true },
    ],
  });
  const withFields = (extra: Record<string, unknown>) => deploymentOAuthApp(fields, env({ shopee_like: { ...app, ...extra } }));
  assert.equal(withFields({}), null, "a required field is missing");
  assert.equal(withFields({ secretExtra: { partnerKey: "ab****cd" } }), null, "a masked secret field");
  assert.equal(withFields({ secretExtra: { partnerKey: "partner-fixture" }, extra: { shop: "demo" } }), null, "a per-sign-in field");
  assert.equal(withFields({ secretExtra: { partnerKey: "partner-fixture", unknown: "x" } }), null, "an undeclared field");
  assert.deepEqual(withFields({ secretExtra: { partnerKey: " partner-fixture " }, extra: { environment: " sandbox " } }), {
    ...app, extra: { environment: "sandbox" }, secretExtra: { partnerKey: "partner-fixture" },
  });
  const perSignIn = detail("shopify_like", { clientConfigFields: [{ key: "shop", location: "extra", connectOnly: true, required: true }] });
  assert.equal(deploymentOAuthApp(perSignIn, env({ shopify_like: app })), null, "the service cannot take an app at all");
  assert.equal(deploymentOAuthApp(shopifyDetail(false), env({ shopify: app })), null, "a shop domain is still needed per sign-in");
});

test("an app is offered for a service whose only required per-sign-in field has a default", () => {
  const twitter = twitterDetail();
  const app = { clientId: "twitter-client", clientSecret: "twitter-fixture-value" };
  assert.deepEqual(deploymentOAuthApp(twitter, env({ twitter: app })), app);
  assert.deepEqual(deploymentOAuthApp(twitter, env({ twitter: { ...app, secretExtra: { appBearerToken: "bearer-fixture" } } })),
    { ...app, secretExtra: { appBearerToken: "bearer-fixture" } });
  assert.equal(deploymentOAuthApp(twitter, env({ twitter: { ...app, extra: { requestedScopes: ["tweet.read"] } } })), null, "the entry cannot set a per-sign-in value");
  assert.equal(deploymentOAuthApp(twitter, env({ twitter: { ...app, scopes: ["tweet.read"] } })), null, "undeclared permissions");
});
