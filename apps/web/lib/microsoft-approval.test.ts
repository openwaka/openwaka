import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServiceDetail } from "@waka/connector-client";

import { adminApprovalResultPath, microsoftAdminApproval } from "./microsoft-approval";

const callbackUrl = "https://waka.example/api/connector-oauth/callback";
const detail = (service: string, scopes: string[] = [], authTypes: ServiceDetail["authTypes"] = ["oauth2"]): ServiceDetail => ({
  service, displayName: service, searchAliases: [], iconUrl: null, homepageUrl: null, categories: [], authTypes,
  apiKeyConfig: null, customCredentialConfig: null,
  oauthClientConfig: {
    service, clientConfigPolicy: "default_only", configured: true, nextConnectSource: "default",
    authorizationOptions: scopes.map((id) => ({ id })),
    clientConfigFields: [{ key: "tenant", label: "Tenant", location: "extra", inputType: "text", required: true, defaultValue: "common" }],
  } as ServiceDetail["oauthClientConfig"],
});
const app = { clientId: "app-id", clientSecret: "app-secret", extra: { tenant: "common" } };
const env = (service: string, entry: object = app) => ({ WAKA_CONNECTOR_OAUTH_APPS: JSON.stringify({ [service]: entry }) });

test("the deployment's Microsoft app gets an approval link with its own permissions", () => {
  const scopes = ["User.Read", "offline_access", "Files.ReadWrite"];
  const link = microsoftAdminApproval(detail("one_drive", scopes), { otherApp: false, callbackUrl, env: env("one_drive", { ...app, scopes }) });
  const url = new URL(link!.url!);
  assert.equal(url.origin + url.pathname, "https://login.microsoftonline.com/organizations/v2.0/adminconsent");
  assert.deepEqual([url.searchParams.get("client_id"), url.searchParams.get("redirect_uri")], ["app-id", callbackUrl]);
  assert.equal(url.searchParams.get("scope"), "https://graph.microsoft.com/User.Read offline_access https://graph.microsoft.com/Files.ReadWrite");
  assert.equal(link!.url!.includes("app-secret"), false);
  assert.match(adminApprovalResultPath(new URLSearchParams({ state: url.searchParams.get("state")!, admin_consent: "True" }))!, /approved=1/);

  const tenant = microsoftAdminApproval(detail("outlook"), { otherApp: false, callbackUrl, env: env("outlook", { ...app, extra: { tenant: "contoso.example" } }) });
  assert.match(tenant!.url!, /\/contoso\.example\/v2\.0\/adminconsent\?/);
  assert.equal(new URL(tenant!.url!).searchParams.get("scope"), "https://graph.microsoft.com/.default", "without declared permissions, the app's own");
});

test("a deployment's SharePoint app asks an administrator for the ordinary permissions, and for creating lists only when set", () => {
  const ordinary = ["User.Read", "offline_access", "Files.ReadWrite", "Sites.Read.All", "Sites.ReadWrite.All"];
  const sharepoint = detail("sharepoint", ["Files.Read", "Sites.Manage.All"]);
  sharepoint.oauthClientConfig!.oauthScopes = ordinary;
  const organizations = { ...app, extra: { tenant: "organizations" } };
  const link = (entry: object) => microsoftAdminApproval(sharepoint, { otherApp: false, callbackUrl, env: env("sharepoint", entry) })!.url;
  const url = new URL(link(organizations)!);
  assert.equal(url.pathname, "/organizations/v2.0/adminconsent");
  assert.equal(url.searchParams.get("scope"), "https://graph.microsoft.com/User.Read offline_access https://graph.microsoft.com/Files.ReadWrite https://graph.microsoft.com/Sites.Read.All https://graph.microsoft.com/Sites.ReadWrite.All");
  assert.match(new URL(link({ ...organizations, scopes: [...ordinary, "Sites.Manage.All"] })!).searchParams.get("scope")!, /Sites\.Manage\.All$/);
  assert.equal(link({ clientId: "app-id", clientSecret: "app-secret" }), null, "the tenant is required, so the entry is ignored without it");
});

test("other apps get no link, and services without a Microsoft administrator nothing at all", () => {
  const options = { otherApp: false, callbackUrl, env: env("one_drive") };
  assert.deepEqual(microsoftAdminApproval(detail("one_drive"), { ...options, otherApp: true }), { url: null }, "the team's app replaces the deployment's");
  assert.deepEqual(microsoftAdminApproval(detail("one_drive"), { ...options, env: {} }), { url: null }, "the hosted client");
  assert.deepEqual(microsoftAdminApproval(detail("one_drive"), { ...options, callbackUrl: null }), { url: null });
  assert.equal(microsoftAdminApproval(detail("gmail"), { ...options, env: env("gmail") }), null);
  assert.equal(microsoftAdminApproval(detail("one_drive", [], ["api_key"]), options), null);
  assert.equal(microsoftAdminApproval(detail("one_drive"), { ...options, env: env("one_drive", { ...app, extra: { tenant: "consumers" } }) }), null);
});

test("only Microsoft's own yes counts as approved", () => {
  const state = "waka-admin-approval";
  const path = (query: Record<string, string>) => adminApprovalResultPath(new URLSearchParams(query));
  assert.equal(path({ state, admin_consent: "True", tenant: "any" }), "/connect/admin-approval?approved=1");
  const refused: Record<string, string>[] = [{ state }, { state, admin_consent: "False" }, { state, error: "access_denied" }, { state, admin_consent: "True", error: "consent_required" }];
  for (const query of refused) assert.equal(path(query), "/connect/admin-approval");
  assert.equal(path({ code: "abc", state: "provider-state" }), null);
  assert.equal(path({ admin_consent: "True" }), null);
});
