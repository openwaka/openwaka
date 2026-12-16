import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectorOAuthSettings } from "./connector-oauth-settings";
import { readClientConfigFields } from "@/lib/connector-connect-mode";
import { LocaleProvider } from "@/lib/i18n";

test("the OAuth app form shows public defaults, masks secret fields and labels multiline values", () => {
  const clientConfigFields = readClientConfigFields({
    service: "fixture", configured: false, clientConfigPolicy: "user_required",
    clientConfigFields: [
      { key: "environment", label: "Environment", location: "extra", inputType: "text", defaultValue: "production", description: "Use matching keys.", placeholder: "sandbox" },
      { key: "partnerKey", location: "secretExtra", inputType: "text", required: true, defaultValue: "never-render" },
      { key: "password", location: "extra", inputType: "password", defaultValue: "never-render" },
      { key: "regions", location: "extra", inputType: "string_array", defaultValue: ["us", "ca"] },
      { key: "options", location: "extra", inputType: "json", placeholder: "{}" },
      { key: "notes", location: "extra", inputType: "textarea" },
    ],
  });
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <ConnectorOAuthSettings organizationId="team" service="fixture" onSaved={() => {}} settings={{
        configured: false, configurable: true, unavailable: false, systemAvailable: false, deploymentAvailable: false,
        callbackUrl: "https://example.test/callback", registrationUrl: null, clientConfigFields, scopeOptions: [],
      }} />
    </LocaleProvider>,
  );
  assert.match(html, /Environment \(Optional\)/);
  assert.match(html, /Use matching keys\./);
  assert.match(html, /placeholder="sandbox"/);
  assert.match(html, /value="production"/);
  assert.match(html, /partnerKey \(Required\)/);
  assert.doesNotMatch(html, /never-render/);
  assert.equal(html.match(/type="password"/g)?.length, 3);
  assert.equal(html.match(/<textarea/g)?.length, 3);
  assert.match(html, /us\nca<\/textarea>/);
  assert.match(html, /placeholder="\{\}"/);
});

test("a team without its own app sees the deployment's app instead of the setup form", () => {
  const render = (settings: { systemAvailable: boolean; deploymentAvailable: boolean }, locale: "en" | "zh" = "en") => renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}>
      <ConnectorOAuthSettings organizationId="team" service="fixture" onSaved={() => {}} settings={{
        configured: false, configurable: true, unavailable: false, ...settings,
        callbackUrl: "https://example.test/callback", registrationUrl: null, clientConfigFields: [], scopeOptions: [],
      }} />
    </LocaleProvider>,
  );
  for (const systemAvailable of [false, true]) {
    const html = render({ systemAvailable, deploymentAvailable: true });
    assert.match(html, /Using the OAuth application provided by this deployment/);
    assert.match(html, /Use your team application/);
    assert.doesNotMatch(html, /Client Secret/);
  }
  assert.match(render({ systemAvailable: false, deploymentAvailable: true }, "zh"), /正在使用此部署提供的 OAuth 应用/);
  assert.match(render({ systemAvailable: true, deploymentAvailable: false }), /Using the platform OAuth application/);
  assert.match(render({ systemAvailable: false, deploymentAvailable: false }), /Client Secret/);
});
