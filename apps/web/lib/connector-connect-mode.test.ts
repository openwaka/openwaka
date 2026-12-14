import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServiceDetail } from "@waka/connector-client";
import { shopifyDetail } from "./api/shopify-oauth-fixture";
import { appClientConfigFields, canConfigureOAuth, normalizeOAuthFields, oauthClientReady, resolveChatConnectMode } from "./connector-connect-mode";

const environment = { key: "environment", location: "extra", inputType: "text", defaultValue: "production" };

function detail(clientConfigFields: unknown): ServiceDetail {
  return {
    ...shopifyDetail(false),
    authTypes: ["oauth2"],
    oauthClientConfig: { service: "shopify", configured: true, clientConfigPolicy: "default_only", clientConfigFields },
  };
}

test("only OAuth apps without per-connection inputs can be configured, independently of hosted readiness", () => {
  const required = detail([{ ...environment, required: true }]);
  assert.equal(canConfigureOAuth(required), true);
  assert.equal(oauthClientReady(required.oauthClientConfig), false);
  assert.equal(resolveChatConnectMode(required, false), "web_only");
  assert.equal(resolveChatConnectMode(required, true), "oauth");
  assert.equal(canConfigureOAuth({ ...required, authTypes: ["api_key"] }), false);
  assert.equal(canConfigureOAuth(shopifyDetail(false)), false);
  const mixed = detail([environment, { key: "shop", location: "extra", connectOnly: true }]);
  assert.equal(canConfigureOAuth(mixed), false);
  assert.equal(oauthClientReady(mixed.oauthClientConfig), true);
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
