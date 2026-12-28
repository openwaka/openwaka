import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServiceDetail } from "@waka/connector-client";
import { shopifyDetail } from "./api/shopify-oauth-fixture";
import { twitterDetail } from "./api/twitter-oauth-fixture";
import { appClientConfigFields, canConfigureOAuth, connectModes, normalizeOAuthFields, oauthClientReady, resolveChatConnectMode } from "./connector-connect-mode";

const environment = { key: "environment", location: "extra", inputType: "text", defaultValue: "production" };

function detail(clientConfigFields: unknown): ServiceDetail {
  return {
    ...shopifyDetail(false),
    authTypes: ["oauth2"],
    oauthClientConfig: { service: "shopify", configured: true, clientConfigPolicy: "default_only", clientConfigFields },
  };
}

test("OAuth apps without required per-connection inputs can be configured, independently of hosted readiness", () => {
  const required = detail([{ ...environment, required: true }]);
  assert.equal(canConfigureOAuth(required), true);
  assert.equal(oauthClientReady(required.oauthClientConfig), false);
  assert.equal(resolveChatConnectMode(required, false), "setup_required");
  // Whoever has an API key does not have to wait for an admin.
  assert.equal(resolveChatConnectMode({ ...required, authTypes: ["oauth2", "api_key"] }, false), "credentials");
  assert.equal(resolveChatConnectMode(required, true), "oauth");
  assert.equal(canConfigureOAuth({ ...required, authTypes: ["api_key"] }), false);
  assert.equal(canConfigureOAuth(shopifyDetail(false)), false);
  const optionalConnectOnly = detail([environment, { key: "shop", location: "extra", connectOnly: true }]);
  assert.equal(canConfigureOAuth(optionalConnectOnly), true);
  assert.deepEqual(appClientConfigFields(optionalConnectOnly)?.map((field) => field.key), ["environment"]);
  assert.equal(normalizeOAuthFields(appClientConfigFields(optionalConnectOnly)!, { extra: { shop: "demo" } }).ok, false);
  assert.equal(oauthClientReady(optionalConnectOnly.oauthClientConfig), true);
  const requiredConnectOnly = detail([environment, { key: "shop", location: "extra", connectOnly: true, required: true }]);
  assert.equal(canConfigureOAuth(requiredConnectOnly), false);
  assert.equal(oauthClientReady(requiredConnectOnly.oauthClientConfig), false);
});

test("a required per-sign-in field with a default takes an app, while one without a default still blocks", () => {
  const twitter = twitterDetail();
  assert.equal(canConfigureOAuth(twitter), true);
  assert.deepEqual(appClientConfigFields(twitter)?.map((field) => field.key), ["appBearerToken"]);
  assert.equal(resolveChatConnectMode(twitter, false), "setup_required");
  assert.equal(resolveChatConnectMode(twitter, true), "oauth");
  assert.equal(normalizeOAuthFields(appClientConfigFields(twitter)!, { extra: { requestedScopes: ["tweet.read"] } }).ok, false, "the app cannot set a per-sign-in value");

  assert.equal(canConfigureOAuth(shopifyDetail(false)), false, "a shop domain has no default");
  assert.equal(resolveChatConnectMode({ ...shopifyDetail(false), authTypes: ["oauth2"] }, false), "unsupported");

  const region = { key: "region", location: "extra", connectOnly: true, required: true };
  assert.equal(canConfigureOAuth(detail([{ ...region, defaultValue: " eu " }])), true);
  assert.equal(canConfigureOAuth(detail([{ ...region, inputType: "string_array", defaultValue: ["eu"] }])), true);
  for (const field of [
    { ...region, defaultValue: "  " }, { ...region, inputType: "string_array", defaultValue: [" ", ""] },
    { ...region, inputType: "string_array", defaultValue: "eu" }, { ...region, defaultValue: ["eu"] },
    { ...region, inputType: "password", defaultValue: "secret-default" }, { ...region, location: "secretExtra", defaultValue: "secret-default" },
  ]) {
    assert.equal(canConfigureOAuth(detail([field])), false, JSON.stringify(field));
  }
});

test("a service that also accepts the team's own app still signs in through the hosted one", () => {
  // What OOMOL returns for Gmail and the other Google services since 2026-12-25.
  const google = (config: Record<string, unknown>): ServiceDetail => ({
    ...detail(undefined),
    oauthClientConfig: {
      service: "gmail", configured: true, clientConfigPolicy: "user_optional", systemClientAvailable: true,
      userClientConfigured: false, nextConnectSource: "default", ...config,
    },
  });
  assert.deepEqual(connectModes(google({})), ["oauth"]);
  assert.equal(resolveChatConnectMode(google({}), false), "oauth");
  assert.equal(canConfigureOAuth(google({})), true, "a team can still register its own app");
  const withoutHosted = google({ configured: false, systemClientAvailable: false, nextConnectSource: "unconfigured" });
  assert.deepEqual(connectModes(withoutHosted), ["setup_required"]);
  assert.deepEqual(connectModes(google({ clientConfigPolicy: "user_required", nextConnectSource: "user" })), ["setup_required"]);
});

test("malformed provider declarations cannot silently enable OAuth", () => {
  for (const field of [
    null, "invalid", { ...environment, key: "bad key" }, { ...environment, key: "__proto__" },
    { ...environment, location: "other", required: true }, { ...environment, inputType: "unknown" },
    { ...environment, connectOnly: "true" }, { ...environment, required: "true" },
    { ...environment, location: "secretExtra", inputType: "string_array" },
  ]) {
    const service = detail([field]);
    assert.equal(canConfigureOAuth(service), false);
    assert.equal(oauthClientReady(service.oauthClientConfig), false);
  }
  assert.equal(canConfigureOAuth(detail([environment, environment])), false);
  assert.equal(canConfigureOAuth(detail({})), false);
});

test("enforces field limits and drops empty optional values without changing JSON to an object", () => {
  const fields = appClientConfigFields(detail([
    { key: "items", location: "extra", inputType: "string_array" },
    { key: "notes", location: "extra", inputType: "textarea", minLength: 2, maxLength: 5 },
    { key: "data", location: "extra", inputType: "json" },
    { key: "token", location: "secretExtra", inputType: "text" },
    { key: "password", location: "extra", inputType: "password" },
  ]));
  assert.ok(fields);
  assert.deepEqual(normalizeOAuthFields(fields, { extra: { items: [" "], notes: " " }, secretExtra: { token: " " } }), { ok: true, values: {} });
  assert.deepEqual(normalizeOAuthFields(fields, { extra: { data: " [1] ", notes: " hello ", items: [" a ", "", "b"] } }),
    { ok: true, values: { extra: { data: "[1]", notes: "hello", items: ["a", "b"] } } });
  for (const extra of [{ items: Array(33).fill("a") }, { items: ["x".repeat(4097)] }, { notes: " a " }, { notes: "abcdef" }, { data: "[" }]) {
    assert.equal(normalizeOAuthFields(fields, { extra }).ok, false);
  }
  for (const body of [{ extra: { password: "••••" } }, { secretExtra: { token: "a****b" } }]) {
    const result = normalizeOAuthFields(fields, body);
    assert.ok(!result.ok);
    assert.equal(result.error, "oauth_client_secret_masked");
  }
});
