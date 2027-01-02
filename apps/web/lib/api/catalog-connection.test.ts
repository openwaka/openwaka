import { captureEvents } from "../event-log-fixture";
import { ATTEMPT_TTL_MS, db, docDataSources, orgConnectionExternalName, requireRow, saveDocDataSources, tables, whereSql } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";

import { and, eq, inArray, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { OomolConnectorError, type ServiceDetail } from "@waka/connector-client";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { CatalogTeamFixture } from "./catalog-team-fixture";
import {
  chatConnectSummary,
  CATALOG_DETAIL_CACHE_LIMIT,
  CATALOG_DETAIL_CACHE_TTL_MS,
  connectModes,
  deleteOAuthApplication,
  disconnectServiceAccount,
  finishChatAttempt,
  renameServiceAccount,
  updateServiceAccountExternalAccess,
  updateServiceAccountScope,
  listConnectorCatalog,
  listServiceAccounts,
  listSignInServices,
  loadCatalogDetailForTests,
  readClientConfigFields,
  resetCatalogCacheForTests,
  saveCatalogApiKey,
  saveOAuthApplication,
  setCatalogCacheNowForTests,
  setOomolProjectClientForTests,
  setOomolTeamClientForTests,
  startCatalogOAuth,
  type CatalogList,
} from "./catalog-connection";
import { shopifyDetail, SHOPIFY_REQUESTED_SCOPES } from "./shopify-oauth-fixture";
import { POST as saveApiKey } from "../../app/api/orgs/[orgId]/connectors/[service]/api-key/route";
import { POST as saveCustom } from "../../app/api/orgs/[orgId]/connectors/[service]/custom/route";
import { GET as accountsRoute } from "../../app/api/orgs/[orgId]/connectors/[service]/accounts/route";
import { DELETE as removeRoute, PATCH as renameRoute } from "../../app/api/orgs/[orgId]/connectors/[service]/accounts/[id]/route";
import { DELETE as removeApplicationRoute, POST as saveApplicationRoute, PUT as replaceApplicationRoute } from "../../app/api/orgs/[orgId]/connectors/[service]/oauth-application/route";
import { POST as startRoute } from "../../app/api/orgs/[orgId]/connectors/[service]/oauth/route";
import { GET as listRoute } from "../../app/api/orgs/[orgId]/connectors/route";

const orgA = randomUUID();
const orgB = randomUUID();
const admin = randomUUID();
const member = randomUUID();

function teamOnlyCounts(active: number, reconnecting = 0) {
  const team = { active, reconnecting, expired: 0 };
  const none = { active: 0, reconnecting: 0, expired: 0 };
  return { ...team, team, department: none, shared: none, personal: none };
}

after(async () => {
  setOomolTeamClientForTests(undefined);
  setOomolProjectClientForTests(undefined);
  setSessionResolverForTests(undefined);
  await db.delete(tables.connection).where(inArray(tables.connection.organizationId, [orgA, orgB]));
  await db.delete(tables.member).where(inArray(tables.member.organizationId, [orgA, orgB]));
  await db.delete(tables.organization).where(inArray(tables.organization.id, [orgA, orgB]));
  await db.delete(tables.user).where(inArray(tables.user.id, [admin, member]));
  await db.$client.end();
});

before(async () => {
  process.env.CHANNEL_SECRET_KEY ||= "test-channel-secret-key-32chars!!";
  process.env.BETTER_AUTH_URL ||= "http://localhost:3000";
  await db.insert(tables.user).values({ id: admin, name: "Admin", email: `${admin}@example.com` });
  await db.insert(tables.user).values({ id: member, name: "Member", email: `${member}@example.com` });
  await db.insert(tables.organization).values({ id: orgA, name: "Org A", slug: `a-${orgA.slice(0, 8)}` });
  await db.insert(tables.organization).values({ id: orgB, name: "Org B", slug: `b-${orgB.slice(0, 8)}` });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgA, userId: admin, role: "admin" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgA, userId: member, role: "member" });
});

describe("catalog org connection", { concurrency: 1 }, () => {
  it("forwards the user's locale and keeps English and Chinese permission metadata in separate caches", async () => {
    const fixture = new CatalogTeamFixture();
    const client = await fixture.start();
    setOomolTeamClientForTests(client);
    setOomolProjectClientForTests(fixture.projectClient());
    setSessionResolverForTests(async () => admin);
    try {
      const read = async (headers: Record<string, string>) => {
        const response = await accountsRoute(new Request("http://localhost/accounts", { headers }), { params: Promise.resolve({ orgId: orgA, service: "github" }) });
        assert.equal(response.status, 200);
        return (await response.json()).oauthSettings.scopeOptions as Array<{ id: string; label: string; required: boolean }>;
      };
      const english = await read({ cookie: "waka_locale=en", "accept-language": "zh-CN" });
      const chinese = await read({ cookie: "waka_locale=zh", "accept-language": "en-US" });
      assert.equal(english.find((option) => option.id === "repo")?.label, "Repository access");
      assert.equal(chinese.find((option) => option.id === "repo")?.label, "仓库访问权限");
      assert.deepEqual(await read({ "accept-language": "zh-CN, en;q=0.5" }), chinese);
      assert.deepEqual(await read({}), english);
      assert.deepEqual(await read({ cookie: "waka_locale=pt-BR" }), english);
      assert.deepEqual(fixture.recorded.filter((call) => call.path === "/v1/providers/github").map((call) => call.language), ["en-US", "zh-CN", "en-US"]);
      assert.equal(chinese.find((option) => option.id === "read:user")?.required, true);
    } finally { await fixture.close(); setSessionResolverForTests(undefined); }
  });

  it("rejects undeclared scopes, missing required scopes and dependencies before creating an OAuth app", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const input = { clientId: "scope-client", clientSecret: "scope-secret" };
    try {
      for (const scopes of [[], ["repo"], ["read:user", "workflow"], ["read:user", "read:org"]]) {
        assert.deepEqual(await saveOAuthApplication(actor(), "github", { ...input, scopes }), { ok: false, status: 400, error: "oauth_scopes_invalid" });
      }
      assert.equal(fixture.recorded.some((call) => call.method === "POST"), false);
      assert.deepEqual(await saveOAuthApplication(actor(), "github", { ...input, scopes: ["read:user", "repo", "workflow"] }), { ok: true });
      const create = fixture.recorded.find((call) => call.method === "POST" && call.path.endsWith("/provider-configs"));
      assert.deepEqual((create?.body?.oauth as { scopes: string[] }).scopes, ["read:user", "repo", "workflow"]);
    } finally { await fixture.close(); }
  });

  it("passes the QuickBooks environment through the application route and omits blank optional values", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    setSessionResolverForTests(async () => admin);
    const input = { clientId: "fixture-id", clientSecret: "fixture-value", scopes: [] };
    try {
      const page = await listServiceAccounts(actor(), "quickbooks");
      assert.ok(!("ok" in page));
      assert.equal(page.oauthSettings?.configurable, true);
      assert.equal(page.oauthSettings?.clientConfigFields[0]?.defaultValue, "production");
      assert.deepEqual(page.service.modes, ["setup_required"]);
      const response = await saveApplicationRoute(new Request("http://localhost/oauth-application", {
        method: "POST", body: JSON.stringify({ ...input, extra: { environment: " sandbox " } }),
      }), { params: Promise.resolve({ orgId: orgA, service: "quickbooks" }) });
      assert.equal(response.status, 200);
      assert.deepEqual(await saveOAuthApplication({ ...actor(), organizationId: orgB }, "quickbooks", {
        ...input, extra: { environment: " " }, secretExtra: {},
      }), { ok: true });
      const writes = fixture.recorded.filter((call) => call.method === "POST").map((call) => call.body?.oauth as Record<string, unknown>);
      assert.equal(writes.length, 2);
      assert.deepEqual(writes[0].extra, { environment: "sandbox" });
      assert.equal("scopes" in writes[0], false);
      assert.equal("extra" in writes[1], false);
      assert.equal("secretExtra" in writes[1], false);
    } finally { await fixture.close(); setSessionResolverForTests(undefined); }
  });

  it("validates Shopee application fields before creating or retiring a configuration", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const input = { clientId: "fixture-id", clientSecret: "fixture-value", scopes: [], extra: { environment: "production" } };
    const invalid = { ok: false, status: 400, error: "invalid_input" };
    try {
      for (const fields of [
        {}, { secretExtra: null }, { secretExtra: [] }, { secretExtra: { partnerKey: " " } },
        { secretExtra: { partnerKey: ["value"] } }, { secretExtra: { partnerKey: "value", unknown: "x" } },
        { secretExtra: { partnerKey: "value", environment: "sandbox" } },
        { extra: { ...input.extra, partnerKey: "value" }, secretExtra: { partnerKey: "value" } },
        { extra: { ...input.extra, undeclared: "" }, secretExtra: { partnerKey: "value" } },
      ]) {
        assert.deepEqual(await saveOAuthApplication(actor(), "shopee", { ...input, ...fields }), invalid);
      }
      assert.deepEqual(await saveOAuthApplication(actor(), "shopee", { ...input, secretExtra: { partnerKey: " ab****cd " } }),
        { ok: false, status: 400, error: "oauth_client_secret_masked" });
      assert.deepEqual(await saveOAuthApplication(actor(), "shopee", { ...input, secretExtra: { partnerKey: " fixture-partner " } }), { ok: true });
      assert.deepEqual(await saveOAuthApplication(actor(), "shopee", input, "replace"), invalid);
      const writes = fixture.recorded.filter((call) => call.method !== "GET");
      assert.equal(writes.length, 1);
      const oauth = writes[0].body?.oauth as Record<string, unknown>;
      assert.deepEqual(oauth.extra, input.extra);
      assert.deepEqual(oauth.secretExtra, { partnerKey: "fixture-partner" });
      const page = await listServiceAccounts(actor(), "shopee");
      assert.ok(!("ok" in page));
      assert.deepEqual(page.service.modes, ["oauth"]);
      assert.equal(JSON.stringify(page).includes("fixture-partner"), false);
    } finally { await fixture.close(); }
  });

  it("validates JSON and string arrays before sending normalized values to the provider", async () => {
    const detail = policyDetail("user_required", false);
    assert.ok(detail.oauthClientConfig);
    detail.oauthClientConfig.clientConfigFields = [
      { key: "options", location: "extra", inputType: "json", maxLength: 16 },
      { key: "regions", location: "extra", inputType: "string_array", minLength: 2, maxLength: 3, minItems: 2, maxItems: 3, required: true },
    ];
    setOomolTeamClientForTests({ async listServices() { return { services: [detail], totalCount: 1 }; }, async getService() { return detail; } });
    const writes: unknown[] = [];
    setOomolProjectClientForTests({ ...scriptedProject({}), async createCustomOAuthConfig({ client }) { writes.push(client.extra); return { id: "pc_fixture" }; } });
    const save = (regions: unknown, options: unknown = "{}") => saveOAuthApplication(actor(), detail.service, {
      clientId: "fixture-id", clientSecret: "fixture-value", scopes: [], extra: { regions, options },
    });
    const invalid = { ok: false, status: 400, error: "invalid_input" };
    for (const regions of [[], [" "], ["us"], ["us", 2], ["us", "a"], ["us", "long"], ["us", "ca", "gb", "de"], "us\nca"]) {
      assert.deepEqual(await save(regions), invalid);
    }
    for (const options of ["{", {}, null, JSON.stringify({ key: "x".repeat(16) })]) {
      assert.deepEqual(await save(["us", "ca"], options), invalid);
    }
    assert.deepEqual(await save([" us ", "", "ca"], ' {"key":1} '), { ok: true });
    assert.deepEqual(writes, [{ regions: ["us", "ca"], options: '{"key":1}' }]);
  });

  it("keeps raw-only provider defaults and rejects scope overrides before remote creation", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const detail = policyDetail("default_only", false, "attio");
    assert.ok(detail.oauthClientConfig);
    detail.oauthClientConfig = { ...detail.oauthClientConfig, oauthScopes: ["record_permission:read"] };
    setOomolTeamClientForTests({ async listServices() { return { services: [detail], totalCount: 1 }; }, async getService() { return detail; } });
    const input = { clientId: "attio-client", clientSecret: "attio-secret" };
    try {
      const settings = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in settings));
      assert.deepEqual(settings.oauthSettings?.scopeOptions, []);
      assert.deepEqual(await saveOAuthApplication(actor(), "attio", { ...input, scopes: ["record_permission:read"] }), { ok: false, status: 400, error: "oauth_scopes_invalid" });
      assert.equal(fixture.recorded.some((call) => call.method === "POST"), false);
      assert.deepEqual(await saveOAuthApplication(actor(), "attio", { ...input, scopes: [] }), { ok: true });
      const create = fixture.recorded.find((call) => call.method === "POST" && call.path.endsWith("/provider-configs"));
      assert.ok(create?.body?.oauth);
      assert.equal(Object.hasOwn(create.body.oauth, "scopes"), false, "omitting scopes preserves OOMOL defaults");
    } finally { await fixture.close(); }
  });

  it("keeps accounts and API keys readable when OAuth config discovery fails, while writes remain strict", async (t) => {
    const events = captureEvents(t);
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const detail = { ...policyDetail("default_only", false, "attio"), authTypes: ["oauth2", "api_key"] };
    setOomolTeamClientForTests({ async listServices() { return { services: [detail], totalCount: 1 }; }, async getService() { return detail; } });
    try {
      const added = await saveCatalogApiKey(actor(), "attio", { apiKey: "fixture-key", scope: "team" });
      assert.ok(added.ok);
      const project = fixture.projectClient();
      project.listProviderConfigs = async () => { throw new OomolConnectorError(503, "unavailable", "unavailable"); };
      setOomolProjectClientForTests(project);
      const accounts = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in accounts));
      assert.equal(accounts.accounts[0]?.id, added.connectionId);
      assert.equal(accounts.service.modes.includes("api_key"), true);
      assert.equal(accounts.service.oauthSetup.unavailable, true);
      assert.deepEqual(events.map(e => e.attributes), [{ event: "upstream.failed", org_id: orgA, provider: "oomol", reason: "server_error" }]);
      assert.equal(accounts.oauthSettings?.unavailable, true);
      const catalog = await listConnectorCatalog(actor());
      assert.ok(!("ok" in catalog));
      assert.equal(catalog.services[0]?.accounts.active, 1);
      assert.equal((await startCatalogOAuth(actor(), "attio", { scope: "team" })).ok, false);
      assert.equal((await saveOAuthApplication(actor(), "attio", { clientId: "id", clientSecret: "secret", scopes: [] })).ok, false);
      assert.equal(fixture.recorded.some((call) => call.path.endsWith("/link")), false);
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("keeps a site's live data when the same person signs in again, and deletes it when someone else does", async () => {
    const fixture = new CatalogTeamFixture(), other = await makeTestUser();
    await bindFixture(fixture);
    const detail = { ...policyDetail("default_only", false, "attio"), authTypes: ["api_key"] };
    setOomolTeamClientForTests({ async listServices() { return { services: [detail], totalCount: 1 }; }, async getService() { return detail; } });
    try {
      await makeTestMember(orgA, other);
      const added = await saveCatalogApiKey(actor(), "attio", { apiKey: "fixture-key", scope: "team" });
      assert.ok(added.ok);
      const connectionId = added.connectionId, versionId = randomUUID(), docId = randomUUID();
      const { id: memberId } = requireRow(await db.query.member.findFirst({ where: { organizationId: orgA, userId: admin } }));
      await db.insert(tables.doc).values({ id: docId, organizationId: orgA, title: "Orders", createdByUserId: admin, visibility: "public" });
      await db.insert(tables.docVersion).values({ id: versionId, docId, number: 1, size: 1, sha256: versionId, sourceSha256: versionId, createdByUserId: admin });
      await saveDocDataSources(db, versionId, [{ name: "orders", memberId, connectionId, customApiId: null, mcpServerId: null, operation: "attio.list", input: {}, selection: { rows: "", fields: ["id"] }, refreshMinutes: 60 }]);
      const names = async () => (await docDataSources(versionId)).map(source => source.name);
      const reconnect = (userId: string) => saveCatalogApiKey({ ...actor(), userId }, "attio", { apiKey: "another-key", connectionId });
      assert.ok((await reconnect(admin)).ok);
      assert.deepEqual(await names(), ["orders"]);
      const switched = await reconnect(other);
      assert.ok(switched.ok);
      assert.equal(switched.connectionId, connectionId);
      assert.deepEqual(await names(), []);
    } finally { await fixture.close(); await db.delete(tables.doc).where(eq(tables.doc.organizationId, orgA)); await resetOrg(orgA); await dropTestUsers([other]); }
  });

  it("never switches a reconnect away from its original app, including after a failed link", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    try {
      const started = await startCatalogOAuth(actor(), "github", { scope: "team" });
      assert.ok(started.ok);
      fixture.markConnected(started.connectionRequestId, "original-github");
      await listServiceAccounts(actor(), "github");
      const original = await db.query.connection.findFirst({ where: { id: started.connectionId } }).then(requireRow);
      assert.equal((await saveOAuthApplication(actor(), "github", { clientId: "custom-id", clientSecret: "custom-secret", scopes: ["read:user"] })).ok, true);
      const project = fixture.projectClient();
      const list = project.listProviderConfigs.bind(project);
      project.listProviderConfigs = async () => (await list()).filter((config) => config.id !== original.providerConfigId);
      setOomolProjectClientForTests(project);
      const callsBefore = fixture.recorded.length;
      const missing = await startCatalogOAuth(actor(), "github", { connectionId: started.connectionId });
      assert.deepEqual(missing, { ok: false, status: 409, error: "oauth_application_missing" });
      assert.equal(fixture.recorded.slice(callsBefore).some((call) => call.method !== "GET"), false);
      assert.deepEqual(await db.query.connection.findFirst({ where: { id: started.connectionId } }).then(requireRow), original);
      project.listProviderConfigs = list;
      fixture.failNextPost("/link", "connector_failed", "temporary failure");
      assert.equal((await startCatalogOAuth(actor(), "github", { connectionId: started.connectionId })).ok, false);
      const failed = await db.query.connection.findFirst({ where: { id: started.connectionId } }).then(requireRow);
      assert.equal(failed.providerConfigId, original.providerConfigId);
      const retried = await startCatalogOAuth(actor(), "github", { connectionId: started.connectionId });
      assert.ok(retried.ok);
      assert.equal(fixture.recorded.filter((call) => call.path.endsWith("/link")).at(-1)?.body?.providerConfigId, original.providerConfigId);
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("stores team OAuth applications only in OOMOL and keeps members' account grants private", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const detail = { ...policyDetail("default_only", false, "attio"), authTypes: ["oauth2", "api_key"] };
    setOomolTeamClientForTests({ async listServices() { return { services: [detail], totalCount: 1 }; }, async getService() { return detail; } });
    const self = { organizationId: orgA, userId: member, role: "member" };
    const input = { clientId: "attio-client", clientSecret: "attio-secret-never-return", scopes: [], redirectUri: "https://attacker.example/callback" };
    try {
      const before = await listServiceAccounts(self, "attio");
      assert.ok(!("ok" in before));
      assert.deepEqual(before.service.modes, ["setup_required", "api_key"]);
      assert.equal(before.oauthSettings, null);
      assert.deepEqual(await saveOAuthApplication(self, "attio", input), { ok: false, status: 403, error: "forbidden_role" });
      setSessionResolverForTests(async () => member);
      const forbidden = await saveApplicationRoute(new Request("http://localhost/settings", { method: "POST", body: JSON.stringify(input) }), { params: Promise.resolve({ orgId: orgA, service: "attio" }) });
      assert.equal(forbidden.status, 403);
      setSessionResolverForTests(async () => admin);
      const settings = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in settings));
      const callback = new URL("/api/connector-oauth/callback", process.env.BETTER_AUTH_URL).href;
      assert.equal(settings.oauthSettings?.callbackUrl, callback);
      assert.deepEqual(await saveOAuthApplication(actor(), "attio", { ...input, clientSecret: "" }), { ok: false, status: 400, error: "invalid_input" });
      const saves = await Promise.all([saveOAuthApplication(actor(), "attio", input), saveOAuthApplication(actor(), "attio", { ...input, clientSecret: "second-secret" })]);
      assert.equal(saves.filter((result) => result.ok).length, 1, "unique remote slug prevents competing applications");
      assert.deepEqual(saves.find((result) => !result.ok), { ok: false, status: 409, error: "oauth_application_exists" });
      const creates = fixture.recorded.filter((call) => call.method === "POST" && call.path.endsWith("/provider-configs"));
      assert.ok(creates.length > 0);
      for (const call of creates) assert.equal((call.body?.oauth as { redirectUri: string }).redirectUri, callback, "callback comes only from the canonical server origin");
      assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgA)), 0, "application does not need an account row");
      const saved = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in saved));
      assert.equal(saved.oauthSettings?.configured, true);
      assert.deepEqual(saved.service.modes, ["oauth", "api_key"]);
      assert.equal(JSON.stringify(saved).includes(input.clientSecret), false);
      const other = await listServiceAccounts({ ...actor(), organizationId: orgB }, "attio");
      assert.ok(!("ok" in other));
      assert.deepEqual(other.service.modes, ["setup_required", "api_key"]);
      const again = await saveOAuthApplication(actor(), "attio", input);
      assert.deepEqual(again, { ok: false, status: 409, error: "oauth_application_exists" });
      const started = await startCatalogOAuth(self, "attio", { scope: "personal" });
      assert.ok(started.ok);
      fixture.markConnected(started.connectionRequestId, "attio-private");
      const connected = await listServiceAccounts(self, "attio");
      assert.ok(!("ok" in connected));
      assert.equal(connected.accounts[0]?.status, "active");
      const adminView = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in adminView));
      assert.equal(adminView.accounts.length, 0);
      assert.equal((await disconnectServiceAccount(self, "attio", started.connectionId)).ok, true);
      const after = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in after));
      assert.equal(after.oauthSettings?.configured, true, "last account disconnect preserves the application");
      assert.equal((await saveOAuthApplication({ ...actor(), organizationId: orgB }, "attio", input)).ok, true);
      const configs = await fixture.projectClient().listProviderConfigs();
      assert.equal(configs.length, 2);
      assert.notEqual(configs[0].slug, configs[1].slug);
      const b = await startCatalogOAuth({ ...actor(), organizationId: orgB }, "attio", { scope: "team" });
      assert.ok(b.ok);
      const links = fixture.recorded.filter((call) => call.path.endsWith("/link"));
      assert.notEqual(links[0]?.body?.providerConfigId, links[1]?.body?.providerConfigId);
    } finally { await fixture.close(); await resetOrg(orgA); await resetOrg(orgB); }
  });

  it("lets only admins replace or remove the team OAuth application and expires every account authorized through it", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const detail = { ...policyDetail("default_only", false, "attio"), authTypes: ["oauth2", "api_key"] };
    setOomolTeamClientForTests({ async listServices() { return { services: [detail], totalCount: 1 }; }, async getService() { return detail; } });
    const self = { organizationId: orgA, userId: member, role: "member" };
    const params = { params: Promise.resolve({ orgId: orgA, service: "attio" }) };
    const request = (method: string, body?: unknown) => new Request("http://localhost/oauth-application", { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const replacement = { clientId: "attio-client-2", clientSecret: "attio-secret-2", scopes: [] };
    const privateApp = `attio-private-${randomUUID()}`;
    const teamApp = `attio-team-${randomUUID()}`;
    try {
      assert.deepEqual(await saveOAuthApplication(actor(), "attio", replacement, "replace"), { ok: false, status: 404, error: "not_found" });
      assert.deepEqual(await deleteOAuthApplication(actor(), "attio"), { ok: false, status: 404, error: "not_found" });
      assert.deepEqual(await saveOAuthApplication(actor(), "attio", { clientId: "attio-client-1", clientSecret: "attio-secret-1", scopes: [] }), { ok: true });
      const [original] = await fixture.projectClient().listProviderConfigs();
      assert.ok(original);
      const privateStart = await startCatalogOAuth(self, "attio", { scope: "personal" });
      assert.ok(privateStart.ok);
      fixture.markConnected(privateStart.connectionRequestId, privateApp);
      await listServiceAccounts(self, "attio");
      const teamStart = await startCatalogOAuth(actor(), "attio", { scope: "team" });
      assert.ok(teamStart.ok);
      fixture.markConnected(teamStart.connectionRequestId, teamApp);
      await listServiceAccounts(actor(), "attio");
      const unfinished = await startCatalogOAuth(self, "attio", { scope: "personal" });
      assert.ok(unfinished.ok);
      const apiKey = await saveCatalogApiKey(actor(), "attio", { apiKey: "fixture-key", scope: "team" });
      assert.ok(apiKey.ok);

      setSessionResolverForTests(async () => member);
      assert.equal((await replaceApplicationRoute(request("PUT", replacement), params)).status, 403);
      assert.equal((await removeApplicationRoute(request("DELETE"), params)).status, 403);
      assert.deepEqual(await saveOAuthApplication(self, "attio", replacement, "replace"), { ok: false, status: 403, error: "forbidden_role" });
      assert.deepEqual(await deleteOAuthApplication(self, "attio"), { ok: false, status: 403, error: "forbidden_role" });
      setSessionResolverForTests(async () => admin);
      const callsBefore = fixture.recorded.length;
      for (const clientSecret of ["••••••••", "attio****secret"]) {
        const masked = await replaceApplicationRoute(request("PUT", { ...replacement, clientSecret }), params);
        assert.equal(masked.status, 400);
        assert.deepEqual(await masked.json(), { error: "oauth_client_secret_masked" });
      }
      assert.deepEqual(await saveOAuthApplication({ ...actor(), organizationId: orgB }, "attio", { ...replacement, clientSecret: " **** " }), { ok: false, status: 400, error: "oauth_client_secret_masked" });
      assert.equal(fixture.recorded.length, callsBefore, "a masked secret is refused before any OOMOL call");
      assert.equal(await db.$count(tables.connection, and(eq(tables.connection.organizationId, orgA), eq(tables.connection.status, "expired"))), 0);

      const membership = await db.query.member.findFirst({ where: { organizationId: orgA, userId: member } }).then(requireRow);
      const revocations = () => db.query.connectorRevocation.findMany({ where: { providerConfigId: original.id, userId: { in: [orgA, membership.id] } } });
      const queuedBefore = new Set((await revocations()).map((row) => row.id));
      const replaced = await replaceApplicationRoute(request("PUT", replacement), params);
      assert.equal(replaced.status, 200);
      assert.deepEqual(await replaced.json(), { ok: true });
      const calls = fixture.recorded.slice(callsBefore);
      const removeOld = calls.findIndex((call) => call.method === "DELETE" && call.path.endsWith(`/provider-configs/${original.id}`));
      const create = calls.findIndex((call) => call.method === "POST" && call.path.endsWith("/provider-configs"));
      assert.ok(removeOld >= 0 && create > removeOld, "the old app is deleted before its replacement takes the same slug");
      assert.equal((calls[create]?.body?.oauth as { clientId: string }).clientId, "attio-client-2");
      assert.ok(calls.slice(0, removeOld).filter((call) => call.method === "DELETE" && call.path.includes("/connected-accounts/")).length === 2, "grants are revoked before the app goes");
      assert.deepEqual([...fixture.deletedAppIds].sort(), [privateApp, teamApp].sort());
      const current = (await fixture.projectClient().listProviderConfigs()).filter((config) => config.slug === original.slug);
      assert.equal(current.length, 1);
      assert.notEqual(current[0]?.id, original.id);

      const rows = new Map((await db.query.connection.findMany({ where: { organizationId: orgA, provider: "attio" } })).map((row) => [row.id, row]));
      assert.equal(rows.has(unfinished.connectionId), false, "an unfinished sign-in on the old app is dropped");
      for (const id of [privateStart.connectionId, teamStart.connectionId]) {
        const row = rows.get(id);
        assert.ok(row?.accountLabel);
        assert.deepEqual([row.status, row.connectedAccountId, row.providerConfigId, row.remoteProjectId, row.connectionRequestId, row.startAttemptId], ["expired", null, null, null, null, null]);
      }
      assert.equal(rows.get(apiKey.connectionId)?.status, "active", "accounts on other provider configs are untouched");
      const queued = (await revocations()).filter((row) => !queuedBefore.has(row.id));
      assert.deepEqual(queued.map((row) => row.connectedAccountId ?? row.connectionRequestId).sort(), [privateApp, teamApp, unfinished.connectionRequestId].sort());
      const ownView = await listServiceAccounts(self, "attio");
      assert.ok(!("ok" in ownView));
      assert.equal(ownView.accounts.find((account) => account.id === privateStart.connectionId)?.status, "expired");
      const replacedView = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in replacedView));
      assert.equal(replacedView.oauthSettings?.configured, true);
      assert.deepEqual(replacedView.service.modes, ["oauth", "api_key"]);
      assert.equal(JSON.stringify(replacedView).includes(replacement.clientSecret), false);

      const reconnect = await startCatalogOAuth(actor(), "attio", { connectionId: teamStart.connectionId });
      assert.ok(reconnect.ok, "an expired account reconnects through the replacement instead of oauth_application_missing");
      assert.equal(fixture.recorded.filter((call) => call.path.endsWith("/link")).at(-1)?.body?.providerConfigId, current[0]?.id);

      const removed = await removeApplicationRoute(request("DELETE"), params);
      assert.equal(removed.status, 200);
      assert.deepEqual(await removed.json(), { ok: true });
      assert.equal((await fixture.projectClient().listProviderConfigs()).some((config) => config.slug === original.slug), false);
      const stopped = await db.query.connection.findFirst({ where: { id: teamStart.connectionId } }).then(requireRow);
      assert.deepEqual([stopped.status, stopped.startAttemptId, stopped.providerConfigId], ["expired", null, null], "a reconnect in progress on the removed app is stopped");
      const removedView = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in removedView));
      assert.equal(removedView.oauthSettings?.configured, false);
      assert.deepEqual(removedView.service.modes, ["setup_required", "api_key"], "without a hosted client the service needs setup again");
      assert.equal(removedView.accounts.find((account) => account.id === apiKey.connectionId)?.status, "active");
      const again = await removeApplicationRoute(request("DELETE"), params);
      assert.equal(again.status, 404);
      assert.deepEqual(await again.json(), { error: "not_found" });
    } finally { await fixture.close(); setSessionResolverForTests(undefined); await resetOrg(orgA); }
  });

  it("falls back to the hosted client after removal, and keeps the app if OOMOL fails to delete it", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const detail = policyDetail("default_only", true, "attio");
    setOomolTeamClientForTests({ async listServices() { return { services: [detail], totalCount: 1 }; }, async getService() { return detail; } });
    const lastLink = () => fixture.recorded.filter((call) => call.path.endsWith("/link")).at(-1)?.body?.providerConfigId;
    try {
      assert.deepEqual(await saveOAuthApplication(actor(), "attio", { clientId: "attio-client", clientSecret: "attio-secret", scopes: [] }), { ok: true });
      const [app] = await fixture.projectClient().listProviderConfigs();
      assert.ok(app);
      const started = await startCatalogOAuth(actor(), "attio", { scope: "team" });
      assert.ok(started.ok);
      assert.equal(lastLink(), app.id);
      fixture.markConnected(started.connectionRequestId, `attio-team-${randomUUID()}`);
      await listServiceAccounts(actor(), "attio");

      const failing = fixture.projectClient();
      failing.deleteProviderConfig = async () => { throw new OomolConnectorError(502, "network", "unreachable"); };
      setOomolProjectClientForTests(failing);
      assert.deepEqual(await deleteOAuthApplication(actor(), "attio"), { ok: false, status: 502, error: "network" });
      setOomolProjectClientForTests(fixture.projectClient());
      const kept = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in kept));
      assert.equal(kept.oauthSettings?.configured, true);
      assert.equal(kept.accounts[0]?.status, "expired");
      assert.ok((await startCatalogOAuth(actor(), "attio", { connectionId: started.connectionId })).ok);
      assert.equal(lastLink(), app.id, "the expired account reconnects against the app that stayed");

      assert.deepEqual(await deleteOAuthApplication(actor(), "attio"), { ok: true });
      const fallback = await listServiceAccounts(actor(), "attio");
      assert.ok(!("ok" in fallback));
      assert.equal(fallback.oauthSettings?.configured, false);
      assert.equal(fallback.oauthSettings?.systemAvailable, true);
      assert.deepEqual(fallback.service.modes, ["oauth"]);
      assert.equal(fallback.accounts[0]?.status, "expired");
      assert.ok((await startCatalogOAuth(actor(), "attio", { connectionId: started.connectionId })).ok);
      const hosted = (await fixture.projectClient().listProviderConfigs()).find((config) => config.id === lastLink());
      assert.equal(hosted?.oauthSource, "system");
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("connects every team without its own app through one shared deployment app and never returns its credentials", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    bindService(blingDetail());
    const self = { organizationId: orgA, userId: member, role: "member" };
    const callback = new URL("/api/connector-oauth/callback", process.env.BETTER_AUTH_URL).href;
    setSessionResolverForTests(async () => admin);
    try {
      const unset = await listServiceAccounts(actor(), "bling");
      assert.ok(!("ok" in unset));
      assert.deepEqual(unset.service.modes, ["setup_required"], "without the setting a team must register its own app");
      assert.equal(unset.oauthSettings?.deploymentAvailable, false);
      assert.deepEqual(await startCatalogOAuth(actor(), "bling", { scope: "team" }), { ok: false, status: 409, error: "setup_required" });

      setDeploymentApps({ bling: DEPLOYMENT_APP });
      const settings = await listServiceAccounts(actor(), "bling");
      assert.ok(!("ok" in settings));
      assert.deepEqual(settings.service.modes, ["oauth"]);
      assert.deepEqual([settings.oauthSettings?.configured, settings.oauthSettings?.deploymentAvailable, settings.oauthSettings?.systemAvailable], [false, true, false]);
      const memberView = await listServiceAccounts(self, "bling");
      assert.ok(!("ok" in memberView));
      assert.deepEqual(memberView.service.modes, ["oauth"], "members connect without asking an admin");
      assert.equal(fixture.recorded.some((call) => call.method === "POST"), false, "reading the page creates nothing");

      const teamA = await startCatalogOAuth(actor(), "bling", { scope: "team" });
      assert.ok(teamA.ok);
      const [shared, ...others] = await fixture.projectClient().listProviderConfigs();
      assert.deepEqual(others, []);
      assert.match(shared?.slug ?? "", /^waka-deployment-[0-9a-f]{40}$/);
      assert.equal(shared?.oauthSource, "custom");
      const created = fixture.recorded.find((call) => call.method === "POST" && call.path.endsWith("/provider-configs"));
      assert.deepEqual(created?.body?.oauth, { clientConfigSource: "custom", ...DEPLOYMENT_APP, redirectUri: callback });

      // Another instance that has not seen the config yet races to create it and ends up on the same one.
      const stale = fixture.projectClient();
      const list = stale.listProviderConfigs.bind(stale);
      let first = true;
      stale.listProviderConfigs = async (options) => {
        if (!first) return list(options);
        first = false;
        return [];
      };
      setOomolProjectClientForTests(stale);
      const teamB = await startCatalogOAuth({ ...actor(), organizationId: orgB }, "bling", { scope: "team" });
      assert.ok(teamB.ok);
      setOomolProjectClientForTests(fixture.projectClient());
      assert.equal(fixture.recorded.filter((call) => call.method === "POST" && call.path.endsWith("/provider-configs")).length, 2, "the race reached the connector service");
      assert.equal((await fixture.projectClient().listProviderConfigs()).length, 1, "teams share one provider config");
      const links = fixture.recorded.filter((call) => call.path.endsWith("/link"));
      assert.deepEqual(links.map((call) => call.body?.providerConfigId), [shared?.id, shared?.id]);
      assert.notEqual(links[0]?.body?.userId, links[1]?.body?.userId, "each team authorizes as itself");

      // The app keeps its registered callback after a domain change, so both the address and the shared config stay.
      const address = process.env.BETTER_AUTH_URL;
      Object.assign(process.env, { BETTER_AUTH_URL: "https://new.example.com", WAKA_OAUTH_CALLBACK_ORIGIN: address });
      try {
        const moved = await listServiceAccounts(actor(), "bling");
        assert.ok(!("ok" in moved));
        assert.equal(moved.oauthSettings?.callbackUrl, callback);
        assert.ok((await startCatalogOAuth(actor(), "bling", { scope: "team" })).ok);
        assert.equal((await fixture.projectClient().listProviderConfigs()).length, 1);
      } finally {
        process.env.BETTER_AUTH_URL = address;
        delete process.env.WAKA_OAUTH_CALLBACK_ORIGIN;
      }

      fixture.markConnected(teamA.connectionRequestId, `bling-team-${randomUUID()}`);
      const connected = await listServiceAccounts(actor(), "bling");
      assert.ok(!("ok" in connected));
      assert.equal(connected.accounts[0]?.status, "active");
      assert.equal((await startCatalogOAuth(self, "bling", { scope: "personal" })).ok, true);

      const responses = [
        await accountsRoute(new Request("http://localhost/accounts"), { params: Promise.resolve({ orgId: orgA, service: "bling" }) }),
        await listRoute(new Request("http://localhost/connectors"), { params: Promise.resolve({ orgId: orgA }) }),
        await startRoute(new Request("http://localhost/oauth", { method: "POST", body: JSON.stringify({ scope: "team" }) }), { params: Promise.resolve({ orgId: orgA, service: "bling" }) }),
      ];
      for (const response of responses) {
        assert.equal(response.status, 200);
        const text = await response.text();
        assert.equal(text.includes(DEPLOYMENT_APP.clientSecret) || text.includes(DEPLOYMENT_APP.clientId), false, text);
      }
    } finally { setDeploymentApps(null); await fixture.close(); setSessionResolverForTests(undefined); await resetOrg(orgA); await resetOrg(orgB); }
  });

  it("offers a Microsoft approval link only while sign-ins use the deployment's app", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    bindService({ ...blingDetail(), service: "one_drive", displayName: "OneDrive" });
    const memberId = await db.query.member.findFirst({ where: { organizationId: orgA, userId: member } }).then((row) => row!.id);
    // The service page and the chat sign-in page agree.
    const approval = async () => {
      const page = await listServiceAccounts(actor(), "one_drive");
      assert.ok(!("ok" in page));
      const chat = await chatConnectSummary({ orgId: orgA, userId: member, memberId, service: "one_drive", scope: "personal" });
      assert.deepEqual(chat?.adminApproval, page.service.adminApproval);
      return page.service.adminApproval;
    };
    try {
      assert.deepEqual(await approval(), { url: null });
      setDeploymentApps({ one_drive: DEPLOYMENT_APP });
      const link = await approval();
      assert.equal(new URL(link!.url!).searchParams.get("client_id"), DEPLOYMENT_APP.clientId);
      assert.equal(link!.url!.includes(DEPLOYMENT_APP.clientSecret), false);
      assert.deepEqual(await saveOAuthApplication(actor(), "one_drive", { clientId: "own-client", clientSecret: "own-fixture", scopes: [] }), { ok: true });
      assert.deepEqual(await approval(), { url: null });
    } finally { setDeploymentApps(null); await fixture.close(); await resetOrg(orgA); }
  });

  it("offers a reconnect the Microsoft approval link only when the account keeps the deployment's app", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    bindService(policyDetail("default_only", true, "one_drive"));
    const memberId = await db.query.member.findFirst({ where: { organizationId: orgA, userId: member } }).then((row) => row!.id);
    const self = { organizationId: orgA, userId: member, role: "member" };
    const connect = async () => {
      const started = await startCatalogOAuth(self, "one_drive", { scope: "personal" });
      assert.ok(started.ok);
      fixture.markConnected(started.connectionRequestId, `one-drive-${randomUUID()}`);
      await listServiceAccounts(self, "one_drive");
      return started.connectionId;
    };
    // The client ID in the link for a new account and for a reconnect, on the service page and the chat sign-in page.
    const clientId = (approval: { url: string | null } | null | undefined) => {
      assert.ok(approval);
      return approval.url && new URL(approval.url).searchParams.get("client_id");
    };
    const offered = async (connectionId?: string) => {
      const page = await listServiceAccounts(self, "one_drive");
      assert.ok(!("ok" in page));
      const onPage = connectionId ? page.accounts.find((account) => account.id === connectionId) : page.service;
      const chat = await chatConnectSummary({ orgId: orgA, userId: member, memberId, service: "one_drive", scope: "personal", ...(connectionId ? { connectionId } : {}) });
      assert.deepEqual(chat?.adminApproval, onPage?.adminApproval);
      return clientId(onPage?.adminApproval);
    };
    /** The app a reconnect really signs in with. */
    const reconnectSource = async (connectionId: string) => {
      assert.ok((await startCatalogOAuth(self, "one_drive", { connectionId })).ok);
      const configId = fixture.recorded.filter((call) => call.path.endsWith("/link")).at(-1)?.body?.providerConfigId;
      return (await fixture.projectClient().listProviderConfigs()).find((config) => config.id === configId)?.oauthSource;
    };
    try {
      const viaHosted = await connect();
      setDeploymentApps({ one_drive: DEPLOYMENT_APP });
      assert.equal(await offered(), DEPLOYMENT_APP.clientId, "a new account signs in with the deployment's app");
      assert.equal(await offered(viaHosted), null);
      assert.equal(await reconnectSource(viaHosted), "system");

      const viaDeployment = await connect();
      assert.equal(await offered(viaDeployment), DEPLOYMENT_APP.clientId);
      const replaced = { ...DEPLOYMENT_APP, clientId: "replaced-client" };
      setDeploymentApps({ one_drive: replaced });
      assert.equal(await offered(viaDeployment), replaced.clientId, "a reconnect moves from a replaced deployment app to the current one");

      setDeploymentApps({ one_drive: DEPLOYMENT_APP });
      assert.deepEqual(await saveOAuthApplication(actor(), "one_drive", { clientId: "own-client", clientSecret: "own-fixture", scopes: [] }), { ok: true });
      assert.equal(await offered(), null);
      assert.equal(await offered(viaDeployment), DEPLOYMENT_APP.clientId, "the account keeps the deployment's app");
      assert.equal(await reconnectSource(viaDeployment), "custom");
    } finally { setDeploymentApps(null); await fixture.close(); await resetOrg(orgA); }
  });

  it("prefers a team's own app, leaves accounts on the deployment app alone, and falls back to it after removal", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    bindService(blingDetail());
    setDeploymentApps({ bling: DEPLOYMENT_APP });
    const self = { organizationId: orgA, userId: member, role: "member" };
    const lastLink = () => fixture.recorded.filter((call) => call.path.endsWith("/link")).at(-1)?.body?.providerConfigId;
    const row = (id: string) => db.query.connection.findFirst({ where: { id } }).then(requireRow);
    try {
      const viaDeployment = await startCatalogOAuth(actor(), "bling", { scope: "team" });
      assert.ok(viaDeployment.ok);
      const [deployment] = await fixture.projectClient().listProviderConfigs();
      assert.ok(deployment);
      fixture.markConnected(viaDeployment.connectionRequestId, `bling-team-${randomUUID()}`);
      await listServiceAccounts(actor(), "bling");

      assert.deepEqual(await saveOAuthApplication(actor(), "bling", { clientId: "bling-team-client", clientSecret: "bling-team-fixture", scopes: [] }), { ok: true });
      const own = (await fixture.projectClient().listProviderConfigs()).find((config) => config.id !== deployment.id);
      assert.ok(own);
      const ownView = await listServiceAccounts(actor(), "bling");
      assert.ok(!("ok" in ownView));
      assert.deepEqual([ownView.oauthSettings?.configured, ownView.oauthSettings?.deploymentAvailable], [true, true]);
      assert.equal(ownView.accounts[0]?.status, "active", "registering the team's app does not expire accounts on the deployment app");

      const viaTeam = await startCatalogOAuth(self, "bling", { scope: "personal" });
      assert.ok(viaTeam.ok);
      assert.equal(lastLink(), own.id, "new accounts use the team's own app");
      fixture.markConnected(viaTeam.connectionRequestId, `bling-member-${randomUUID()}`);
      await listServiceAccounts(self, "bling");
      const reconnect = await startCatalogOAuth(actor(), "bling", { connectionId: viaDeployment.connectionId });
      assert.ok(reconnect.ok);
      assert.equal(lastLink(), deployment.id, "a reconnect keeps the app the account was authorized with");
      fixture.markConnected(reconnect.connectionRequestId, `bling-team-${randomUUID()}`);
      await listServiceAccounts(actor(), "bling");

      assert.deepEqual(await saveOAuthApplication(actor(), "bling", { clientId: "bling-team-client-2", clientSecret: "bling-team-fixture-2", scopes: [] }, "replace"), { ok: true });
      assert.deepEqual([(await row(viaTeam.connectionId)).status, (await row(viaTeam.connectionId)).providerConfigId], ["expired", null]);
      assert.deepEqual([(await row(viaDeployment.connectionId)).status, (await row(viaDeployment.connectionId)).providerConfigId], ["active", deployment.id],
        "replacing the team's app leaves accounts on the deployment app connected");

      assert.deepEqual(await deleteOAuthApplication(actor(), "bling"), { ok: true });
      assert.deepEqual((await fixture.projectClient().listProviderConfigs()).map((config) => config.id), [deployment.id]);
      const removed = await listServiceAccounts(actor(), "bling");
      assert.ok(!("ok" in removed));
      assert.deepEqual([removed.oauthSettings?.configured, removed.oauthSettings?.deploymentAvailable], [false, true]);
      assert.deepEqual(removed.service.modes, ["oauth"], "without the team's app the service still connects");
      assert.ok((await startCatalogOAuth(self, "bling", { connectionId: viaTeam.connectionId })).ok);
      assert.equal(lastLink(), deployment.id, "an account expired by the removal reconnects through the deployment app");
    } finally { setDeploymentApps(null); await fixture.close(); await resetOrg(orgA); }
  });

  it("gives a changed deployment app its own config and moves accounts to it when they reconnect", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    bindService(blingDetail());
    const self = { organizationId: orgA, userId: member, role: "member" };
    const lastLink = () => fixture.recorded.filter((call) => call.path.endsWith("/link")).at(-1)?.body?.providerConfigId;
    try {
      setDeploymentApps({ bling: DEPLOYMENT_APP });
      const started = await startCatalogOAuth(actor(), "bling", { scope: "team" });
      assert.ok(started.ok);
      const [before] = await fixture.projectClient().listProviderConfigs();
      assert.ok(before);
      fixture.markConnected(started.connectionRequestId, `bling-team-${randomUUID()}`);
      await listServiceAccounts(actor(), "bling");

      setDeploymentApps({ bling: { ...DEPLOYMENT_APP, clientSecret: "bling-deployment-fixture-rotated" } });
      assert.ok((await startCatalogOAuth(self, "bling", { scope: "personal" })).ok);
      const after = (await fixture.projectClient().listProviderConfigs()).find((config) => config.id !== before.id);
      assert.match(after?.slug ?? "", /^waka-deployment-[0-9a-f]{40}$/);
      assert.equal(lastLink(), after?.id);
      const kept = await listServiceAccounts(actor(), "bling");
      assert.ok(!("ok" in kept));
      assert.equal(kept.accounts[0]?.status, "active", "accounts on the earlier app keep working");
      const moved = await startCatalogOAuth(actor(), "bling", { connectionId: started.connectionId });
      assert.ok(moved.ok);
      assert.equal(lastLink(), after?.id, "a reconnect moves to the current deployment app");
      fixture.markConnected(moved.connectionRequestId, `bling-team-${randomUUID()}`);
      await listServiceAccounts(actor(), "bling");

      setDeploymentApps(null);
      const withdrawn = await listServiceAccounts(actor(), "bling");
      assert.ok(!("ok" in withdrawn));
      assert.deepEqual(withdrawn.service.modes, ["setup_required"]);
      assert.deepEqual(await startCatalogOAuth(actor(), "bling", { connectionId: started.connectionId }), { ok: false, status: 409, error: "setup_required" },
        "a reconnect does not stay on an app the deployment no longer provides");
    } finally { setDeploymentApps(null); await fixture.close(); await resetOrg(orgA); }
  });

  it("requires a scope before creation and lets members manage only the accounts they added", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const self = { organizationId: orgA, userId: member, role: "member" };
    setSessionResolverForTests(async () => member);
    try {
      const missingScope = await saveApiKey(new Request("http://localhost/key", { method: "POST", body: JSON.stringify({ apiKey: "key" }) }), { params: Promise.resolve({ orgId: orgA, service: "notification_webhook" }) });
      assert.equal(missingScope.status, 400);
      assert.deepEqual(await startCatalogOAuth(actor(), "github", {}), { ok: false, status: 400, error: "invalid_input" });
      assert.deepEqual(await saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "key" }), { ok: false, status: 400, error: "invalid_input" });
      const response = await saveApiKey(new Request("http://localhost/key", { method: "POST", body: JSON.stringify({ scope: "personal", apiKey: "key", ownerMemberId: "spoof" }) }), { params: Promise.resolve({ orgId: orgA, service: "notification_webhook" }) });
      assert.equal(response.status, 200);
      const created = await response.json() as { connectionId: string; label: string };
      const membership = await db.query.member.findFirst({ where: { organizationId: orgA, userId: member } }).then(requireRow);
      const saved = await db.query.connection.findFirst({ where: { id: created.connectionId } }).then(requireRow);
      assert.equal(saved.ownerMemberId, membership.id);
      assert.equal(fixture.recorded.find((call) => call.path.endsWith("/api-key"))?.body?.userId, membership.id);
      const own = await listServiceAccounts(self, "notification_webhook");
      assert.ok(!("ok" in own));
      assert.equal(own.accounts[0]?.canManage, true);
      assert.equal(own.accounts[0]?.scope, "personal");
      const adminView = await listServiceAccounts(actor(), "notification_webhook");
      assert.ok(!("ok" in adminView));
      assert.equal(adminView.accounts.length, 0);
      assert.deepEqual(await renameServiceAccount(actor(), "notification_webhook", saved.id, "Stolen"), { ok: false, status: 404, error: "not_found" });
      assert.deepEqual(await disconnectServiceAccount(actor(), "notification_webhook", saved.id), { ok: false, status: 404, error: "not_found" });
      assert.equal((await renameServiceAccount(self, "notification_webhook", saved.id, "My account")).ok, true);
      assert.deepEqual(await saveCatalogApiKey(self, "notification_webhook", { apiKey: "new", scope: "team", connectionId: saved.id }), { ok: false, status: 409, error: "connection_changed" });
      assert.deepEqual(await updateServiceAccountScope(actor(), "notification_webhook", saved.id, "team", "personal"), { ok: false, status: 404, error: "not_found" });
      assert.deepEqual(await saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "new", scope: "team", connectionId: saved.id }), { ok: false, status: 404, error: "not_found" });
      const team = await saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "team", scope: "team" });
      assert.ok(team.ok);
      assert.equal(created.label, "Member's Notification Webhook");
      assert.equal(team.label, "Admin's Notification Webhook");
      assert.deepEqual(await renameServiceAccount(self, "notification_webhook", saved.id, team.label), { ok: false, status: 409, error: "label_taken" });
      const added = await saveCatalogApiKey(self, "notification_webhook", { apiKey: "team", scope: "team", label: "Shared inbox" });
      assert.ok(added.ok);
      const teamAccounts = await listServiceAccounts(self, "notification_webhook");
      assert.ok(!("ok" in teamAccounts));
      assert.deepEqual(teamAccounts.accounts.filter((account) => account.scope === "team").map((account) => [account.id, account.canManage]).sort(),
        [[team.connectionId, false], [added.connectionId, true]].sort());
      const forbidden = { ok: false, status: 403, error: "forbidden_role" };
      assert.deepEqual(await saveCatalogApiKey(self, "notification_webhook", { apiKey: "new", connectionId: team.connectionId }), forbidden);
      assert.deepEqual(await renameServiceAccount(self, "notification_webhook", team.connectionId, "Taken over"), forbidden);
      assert.deepEqual(await disconnectServiceAccount(self, "notification_webhook", team.connectionId), forbidden);
      assert.equal((await renameServiceAccount(self, "notification_webhook", added.connectionId, "Support inbox")).ok, true);
      assert.equal((await renameServiceAccount(actor(), "notification_webhook", added.connectionId, "Sales inbox")).ok, true);
      assert.equal((await disconnectServiceAccount(actor(), "notification_webhook", added.connectionId)).ok, true);
      const reconnected = await saveCatalogApiKey(self, "notification_webhook", { apiKey: "new", connectionId: saved.id });
      assert.ok(reconnected.ok);
      assert.equal(reconnected.label, "My account");
      assert.equal((await disconnectServiceAccount(self, "notification_webhook", saved.id)).ok, true);
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("saves access separately from credentials, without any OOMOL calls or account changes", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const viewer = { organizationId: orgA, userId: member, role: "member" };
    try {
      const created = await saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "personal", scope: "personal" });
      assert.ok(created.ok);
      const before = await db.query.connection.findFirst({ where: { id: created.connectionId } }).then(requireRow);
      const callsBefore = fixture.recorded.length;
      const revocations = { userId: { in: [before.remoteUserId, orgA] } };
      const queuedBefore = await db.$count(tables.connectorRevocation, whereSql("connectorRevocation", revocations));
      setSessionResolverForTests(async () => admin);
      const save = await renameRoute(new Request("http://localhost/account", { method: "PATCH", body: JSON.stringify({ scope: "team", expectedScope: "personal", remoteUserId: "spoof" }) }), { params: Promise.resolve({ orgId: orgA, service: "notification_webhook", id: created.connectionId }) });
      assert.equal(save.status, 200);
      assert.equal(fixture.recorded.length, callsBefore, "saving access does not contact OOMOL");
      const shared = await db.query.connection.findFirst({ where: { id: created.connectionId } }).then(requireRow);
      assert.deepEqual({ ...shared, ownerMemberId: before.ownerMemberId, updatedAt: before.updatedAt }, before);
      assert.equal(shared.ownerMemberId, null);
      assert.equal(await db.$count(tables.connectorRevocation, whereSql("connectorRevocation", revocations)), queuedBefore);
      const visible = await listServiceAccounts(viewer, "notification_webhook");
      assert.ok(!("ok" in visible));
      assert.equal(visible.accounts[0]?.scope, "team");
      assert.deepEqual(await updateServiceAccountScope(viewer, "notification_webhook", created.connectionId, "personal", "team"), { ok: false, status: 403, error: "forbidden_role" });
      assert.deepEqual(await updateServiceAccountScope(actor(), "notification_webhook", created.connectionId, "personal", "personal"), { ok: false, status: 409, error: "connection_changed" });
      assert.deepEqual(await updateServiceAccountScope(actor(), "notification_webhook", created.connectionId, "bad", "team"), { ok: false, status: 400, error: "invalid_input" });
      assert.deepEqual(await updateServiceAccountScope(actor(), "notification_webhook", created.connectionId, "personal", undefined), { ok: false, status: 400, error: "invalid_input" });
      assert.deepEqual(await updateServiceAccountScope({ ...actor(), organizationId: orgB }, "notification_webhook", created.connectionId, "personal", "team"), { ok: false, status: 404, error: "not_found" });
      assert.deepEqual(await updateServiceAccountScope(actor(), "notification_webhook", created.connectionId, "personal", "team"), { ok: true, scope: "personal", accessScope: "personal" });
      const hidden = await listServiceAccounts(viewer, "notification_webhook");
      assert.ok(!("ok" in hidden));
      assert.equal(hidden.accounts.length, 0);
      const restored = await db.query.connection.findFirst({ where: { id: created.connectionId } }).then(requireRow);
      assert.deepEqual({ ...restored, updatedAt: before.updatedAt }, before);
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("does not change access in the middle of a reconnect", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    let pending: ReturnType<typeof saveCatalogApiKey> | undefined;
    const held = fixture.holdNext((call) => call.method === "DELETE");
    try {
      const created = await saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "personal", scope: "personal" });
      assert.ok(created.ok);
      pending = saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "new", connectionId: created.connectionId });
      await held.entered;
      assert.deepEqual(await updateServiceAccountScope(actor(), "notification_webhook", created.connectionId, "team", "personal"), { ok: false, status: 409, error: "connection_changed" });
      held.release();
      assert.ok((await pending).ok);
      assert.deepEqual(await updateServiceAccountScope(actor(), "notification_webhook", created.connectionId, "team", "personal"), { ok: true, scope: "team", accessScope: "team" });
    } finally { held.release(); await pending; await fixture.close(); await resetOrg(orgA); }
  });

  it("lets the member who connected a team account replace its credential, and nobody else but admins", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const creator = { organizationId: orgA, userId: member, role: "member" };
    const other = await makeTestUser();
    try {
      await makeTestMember(orgA, other);
      const created = await saveCatalogApiKey(creator, "notification_webhook", { apiKey: "first", scope: "personal" });
      assert.ok(created.ok);
      const target = { apiKey: "next", connectionId: created.connectionId };
      assert.deepEqual(await updateServiceAccountScope(creator, "notification_webhook", created.connectionId, "team", "personal"), { ok: true, scope: "team", accessScope: "team" });
      assert.deepEqual(await saveCatalogApiKey({ ...creator, userId: other }, "notification_webhook", target), { ok: false, status: 403, error: "forbidden_role" });
      assert.ok((await saveCatalogApiKey(creator, "notification_webhook", target)).ok);
      const row = await db.query.connection.findFirst({ where: { id: created.connectionId } }).then(requireRow);
      assert.deepEqual([row.status, row.ownerMemberId, row.connectedByUserId], ["active", null, member]);
      // A member can also add a team account directly, with the same rights over it.
      const direct = await saveCatalogApiKey(creator, "notification_webhook", { apiKey: "new", scope: "team" });
      assert.ok(direct.ok);
      assert.deepEqual(await disconnectServiceAccount({ ...creator, userId: other }, "notification_webhook", direct.connectionId), { ok: false, status: 403, error: "forbidden_role" });
      assert.ok((await disconnectServiceAccount(creator, "notification_webhook", direct.connectionId)).ok);
      assert.deepEqual(await disconnectServiceAccount({ ...creator, userId: other }, "notification_webhook", created.connectionId), { ok: false, status: 403, error: "forbidden_role" });
      // An admin's own credential takes the account over from the member who connected it.
      assert.ok((await saveCatalogApiKey(actor(), "notification_webhook", target)).ok);
      assert.equal((await db.query.connection.findFirst({ where: { id: created.connectionId } }).then(requireRow)).connectedByUserId, admin);
      assert.deepEqual(await saveCatalogApiKey(creator, "notification_webhook", target), { ok: false, status: 403, error: "forbidden_role" });
      assert.deepEqual(await disconnectServiceAccount(creator, "notification_webhook", created.connectionId), { ok: false, status: 403, error: "forbidden_role" });
      assert.ok((await disconnectServiceAccount(actor(), "notification_webhook", created.connectionId)).ok);
    } finally { await fixture.close(); await resetOrg(orgA); await dropTestUsers([other]); }
  });

  it("keeps the original OOMOL subject for OAuth reconnect and disconnect after access changes", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    try {
      const created = await startCatalogOAuth(actor(), "github", { scope: "team" });
      assert.ok(created.ok);
      fixture.markConnected(created.connectionRequestId, "original-team");
      await listServiceAccounts(actor(), "github");
      assert.ok((await updateServiceAccountScope(actor(), "github", created.connectionId, "personal", "team")).ok);
      const reconnect = await startCatalogOAuth(actor(), "github", { connectionId: created.connectionId, scope: "personal" });
      assert.ok(reconnect.ok);
      assert.equal(fixture.recorded.filter((call) => call.path.endsWith("/link")).at(-1)?.body?.userId, orgA);
      fixture.markConnected(reconnect.connectionRequestId, "same-subject");
      const own = await listServiceAccounts(actor(), "github");
      assert.ok(!("ok" in own));
      assert.equal(own.accounts[0]?.status, "active");
      assert.equal(own.accounts[0]?.scope, "personal");
      assert.ok((await disconnectServiceAccount(actor(), "github", created.connectionId)).ok);
      const queued = await db.query.connectorRevocation.findFirst({ where: { connectedAccountId: "same-subject" } }).then(requireRow);
      assert.equal(queued.userId, orgA);
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("lets admins toggle allowExternalChannels on team accounts only and resets it when switching to personal", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const prevFlag = process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
    try {
      const teamAcc = await saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "team-secret", scope: "team", label: "Team Hook" });
      const personalAcc = await saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "my-secret", scope: "personal", label: "My Hook" });
      assert.ok(teamAcc.ok && personalAcc.ok);

      process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
      const before = await listServiceAccounts(actor(), "notification_webhook");
      assert.ok(!("ok" in before));
      assert.equal(before.externalPermissionsEnabled, false);
      assert.equal(before.accounts.find((row) => row.id === teamAcc.connectionId)?.allowExternalChannels, false);

      process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgA;
      const withFlag = await listServiceAccounts(actor(), "notification_webhook");
      assert.ok(!("ok" in withFlag));
      assert.equal(withFlag.externalPermissionsEnabled, true);

      const viewer = { organizationId: orgA, userId: member, role: "member" };
      assert.deepEqual(await updateServiceAccountExternalAccess(viewer, "notification_webhook", teamAcc.connectionId, true), { ok: false, status: 403, error: "forbidden_role" });
      // The member who connected a team account manages it, except for this setting.
      const memberAcc = await saveCatalogApiKey(viewer, "notification_webhook", { apiKey: "member-secret", scope: "personal", label: "Member Hook" });
      assert.ok(memberAcc.ok);
      assert.deepEqual(await updateServiceAccountScope(viewer, "notification_webhook", memberAcc.connectionId, "team", "personal"), { ok: true, scope: "team", accessScope: "team" });
      const managed = await listServiceAccounts(viewer, "notification_webhook");
      assert.ok(!("ok" in managed));
      assert.equal(managed.canManage, false, "the page keeps the external switch and the OAuth settings for admins");
      assert.deepEqual(managed.accounts.map((row) => [row.id, row.canManage]), [[memberAcc.connectionId, true], [teamAcc.connectionId, false]]);
      assert.deepEqual(await updateServiceAccountExternalAccess(viewer, "notification_webhook", memberAcc.connectionId, true), { ok: false, status: 403, error: "forbidden_role" });
      assert.deepEqual(await updateServiceAccountExternalAccess(actor(), "notification_webhook", personalAcc.connectionId, true), { ok: false, status: 400, error: "invalid_input" });
      assert.deepEqual(await updateServiceAccountExternalAccess(actor(), "notification_webhook", teamAcc.connectionId, "true"), { ok: false, status: 400, error: "invalid_input" });

      setSessionResolverForTests(async () => admin);
      const mixed = await renameRoute(
        new Request("http://localhost/account", { method: "PATCH", body: JSON.stringify({ allowExternalChannels: true, scope: "team" }) }),
        { params: Promise.resolve({ orgId: orgA, service: "notification_webhook", id: teamAcc.connectionId }) },
      );
      assert.equal(mixed.status, 400);
      const toggled = await renameRoute(
        new Request("http://localhost/account", { method: "PATCH", body: JSON.stringify({ allowExternalChannels: true }) }),
        { params: Promise.resolve({ orgId: orgA, service: "notification_webhook", id: teamAcc.connectionId }) },
      );
      assert.equal(toggled.status, 200);
      assert.deepEqual(await toggled.json(), { allowExternalChannels: true });
      const enabled = await listServiceAccounts(actor(), "notification_webhook");
      assert.ok(!("ok" in enabled));
      assert.equal(enabled.accounts.find((row) => row.id === teamAcc.connectionId)?.allowExternalChannels, true);

      // Switching a team account to personal automatically resets allowExternalChannels to false.
      assert.deepEqual(await updateServiceAccountScope(actor(), "notification_webhook", teamAcc.connectionId, "personal", "team"), { ok: true, scope: "personal", accessScope: "personal" });
      const row = await db.query.connection.findFirst({ where: { id: teamAcc.connectionId } }).then(requireRow);
      assert.equal(row.allowExternalChannels, false);
    } finally {
      if (prevFlag === undefined) delete process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
      else process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = prevFlag;
      await fixture.close();
      await resetOrg(orgA);
    }
  });

  it("numbers default names within a connector even when personal and team accounts are created concurrently", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    try {
      const created = await Promise.all((["team", "personal", "team"] as const).map((scope) =>
        saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "key", scope }),
      ));
      assert.ok(created.every((row) => row.ok));
      assert.deepEqual(created.flatMap((row) => row.ok ? [row.label] : []).sort(), [
        "Admin's Notification Webhook", "Admin's Notification Webhook 2", "Admin's Notification Webhook 3",
      ]);
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("confirms personal OAuth only for the owner and uses a different subject in another team", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const self = { organizationId: orgA, userId: member, role: "member" };
    const memberB = await db
      .insert(tables.member)
      .values({ id: randomUUID(), organizationId: orgB, userId: member, role: "member" })
      .returning()
      .then(([row]) => requireRow(row));
    try {
      const started = await startCatalogOAuth(self, "github", { scope: "personal" });
      assert.ok(started.ok);
      fixture.markConnected(started.connectionRequestId, "private-github", "My GitHub");
      const hidden = await listServiceAccounts(actor(), "github");
      assert.ok(!("ok" in hidden));
      assert.equal(hidden.accounts.length, 0);
      assert.equal((await db.query.connection.findFirst({ where: { id: started.connectionId } }).then(requireRow)).status, "pending");
      const owned = await listServiceAccounts(self, "github");
      assert.ok(!("ok" in owned));
      assert.equal(owned.accounts[0]?.status, "active");
      const another = await startCatalogOAuth({ ...self, organizationId: orgB }, "github", { scope: "personal" });
      assert.ok(another.ok);
      const links = fixture.recorded.filter((call) => call.path.endsWith("/link"));
      assert.notEqual(links[0]?.body?.userId, links[1]?.body?.userId);
      assert.equal(links[1]?.body?.userId, memberB.id);
      assert.deepEqual(await renameServiceAccount({ ...self, organizationId: orgB }, "github", started.connectionId, "Taken"), { ok: false, status: 404, error: "not_found" });
    } finally { await fixture.close(); await resetOrg(orgA); await resetOrg(orgB); await db.delete(tables.member).where(eq(tables.member.id, memberB.id)).returning().then(([row]) => requireRow(row)); }
  });
  it("queues a late personal OAuth link when its owner leaves during authorization", async () => {
    const organizationId = randomUUID();
    const fixture = new CatalogTeamFixture();
    await db.insert(tables.organization).values({ id: organizationId, name: "Leaving", slug: organizationId });
    const owner = await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId: member, role: "member" }).returning().then(([row]) => requireRow(row));
    await bindFixture(fixture);
    const held = fixture.holdNext((call) => call.method === "POST" && call.path.endsWith("/link"));
    let pending: ReturnType<typeof startCatalogOAuth> | undefined;
    try {
      pending = startCatalogOAuth({ organizationId, userId: member, role: "member" }, "github", { scope: "personal" });
      await held.entered;
      await db.delete(tables.member).where(eq(tables.member.id, owner.id)).returning().then(([row]) => requireRow(row));
      held.release();
      assert.deepEqual(await pending, { ok: false, status: 409, error: "connection_changed" });
      assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, organizationId)), 0);
      const queued = await db.query.connectorRevocation.findFirst({ where: { userId: owner.id } }).then(requireRow);
      assert.ok(queued.connectionRequestId);
      assert.equal(queued.connectedAccountId, null);
    } finally {
      held.release();
      await pending;
      await fixture.close();
      await cleanupOrg(organizationId);
    }
  });

  it("counts each status by scope and excludes another member's personal accounts", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    try {
      const owner = await db.query.member.findFirst({ where: { organizationId: orgA, userId: member } }).then(requireRow);
      const account = (accountLabel: string, status: string, ownerMemberId: string | null = null) => ({
        organizationId: orgA, provider: "github", accountLabel, status, ownerMemberId,
        remoteUserId: ownerMemberId ?? orgA, connectedAccountId: randomUUID(), providerConfigId: "pc", remoteProjectId: "project",
      });
      await db.insert(tables.connection).values([
        account("Shared", "active"), account("Shared old", "expired"),
        account("Home", "active", owner.id), account("Work", "active", owner.id),
        account("Pending", "pending", owner.id), account("Old", "expired", owner.id),
      ]);

      const own = await listConnectorCatalog({ organizationId: orgA, userId: member, role: "member" });
      const other = await listConnectorCatalog(actor());
      assert.ok(!("ok" in own) && !("ok" in other));
      const team = { active: 1, reconnecting: 0, expired: 1 };
      assert.deepEqual(own.services.find((item) => item.service === "github")?.accounts, {
        active: 3, reconnecting: 1, expired: 2, team, department: { active: 0, reconnecting: 0, expired: 0 }, shared: { active: 0, reconnecting: 0, expired: 0 },
        personal: { active: 2, reconnecting: 1, expired: 1 },
      });
      assert.deepEqual(other.services.find((item) => item.service === "github")?.accounts, {
        ...teamOnlyCounts(1), expired: 1, team,
      });
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("lets a member read the catalog and add a team account without managing the service", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    setSessionResolverForTests(async () => member);
    try {
      const read = await listRoute(new Request("http://localhost/connectors?q=communication"), {
        params: Promise.resolve({ orgId: orgA }),
      });
      assert.equal(read.status, 200);
      const body = (await read.json()) as CatalogList;
      assert.equal(body.canManage, false);
      assert.deepEqual(body.services.map((item) => item.service), ["github", "quickbooks", "shopee", "document_service", "notification_app", "notification_webhook"]);
      const webhook = body.services.find((item) => item.service === "notification_webhook");
      assert.deepEqual(webhook, {
        service: "notification_webhook",
        displayName: "Notification Webhook",
        iconUrl: null,
        description: null,
        searchAliases: ["webhook", "communication"],
        categoryIds: ["communication"],
        accounts: teamOnlyCounts(0),
      });
      const query = " COMMUNICATION ".trim().toLowerCase();
      assert.deepEqual(
        body.services
          .filter((item) => [item.service, item.displayName, ...item.searchAliases].join(" ").toLowerCase().includes(query))
          .map((item) => item.service),
        ["document_service", "notification_app", "notification_webhook"],
      );
      assert.equal(fixture.recorded.some((call) =>
        call.path.endsWith("/provider-configs") || call.path.startsWith("/v1/providers/notification_"),
      ), false);

      const started = await startRoute(new Request("http://localhost/connectors/github/oauth", { method: "POST", body: JSON.stringify({ scope: "team" }) }), {
        params: Promise.resolve({ orgId: orgA, service: "github" }),
      });
      assert.equal(started.status, 200);
      const keyed = await saveApiKey(
        new Request("http://localhost/connectors/notification_webhook/api-key", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope: "team", apiKey: "sk-member" }),
        }),
        { params: Promise.resolve({ orgId: orgA, service: "notification_webhook" }) },
      );
      assert.equal(keyed.status, 200);
      const removed = await removeRoute(new Request("http://localhost/connectors/github/accounts/x", { method: "DELETE" }), {
        params: Promise.resolve({ orgId: orgA, service: "github", id: "x" }),
      });
      assert.equal(removed.status, 404);
      const accounts = await accountsRoute(new Request("http://localhost/connectors/github/accounts"), {
        params: Promise.resolve({ orgId: orgA, service: "github" }),
      });
      assert.equal(accounts.status, 200);
      assert.equal(((await accounts.json()) as { canManage: boolean }).canManage, false);
      const webhookAccounts = await listServiceAccounts(actor(), "notification_webhook");
      assert.ok(!("ok" in webhookAccounts));
      assert.equal(webhookAccounts.service.modes.includes("api_key"), true);
      assert.equal(webhookAccounts.service.apiKeyFields[0]?.key, "signingSecret");
      const botAccounts = await listServiceAccounts(actor(), "notification_app");
      assert.ok(!("ok" in botAccounts));
      assert.equal(botAccounts.service.customFields.some((field) => field.key === "appSecret" && field.secret), true);
    } finally {
      await fixture.close();
      await resetOrg(orgA);
    }
  });


  it("keeps declared oauth metadata on the card and forwards it without an alias", async () => {
    const secret = "shopee-partner-secret-value";
    const calls: Array<Record<string, unknown>> = [];
    setOomolTeamClientForTests({
      async listServices() {
        return {
          services: [summary("github", "GitHub"), summary("shopee", "Shopee"), summary("document_service", "Document Service")],
          totalCount: 3,
        };
      },
      async getService(service: string) {
        if (service === "shopee") return shopeeDetail();
        if (service === "document_service") return documentDetail();
        return githubDetail();
      },
    });
    setOomolProjectClientForTests(
      scriptedProject({
        link(input) {
          calls.push(input);
          return saasInitiated(input);
        },
      }),
    );
    setSessionResolverForTests(async () => admin);
    try {
      const page = await listConnectorCatalog({ organizationId: orgA, userId: admin, role: "admin" });
      assert.ok(!("ok" in page));
      if ("ok" in page) return;
      const github = await listServiceAccounts(actor(), "github");
      assert.ok(!("ok" in github));
      assert.equal(github.service.modes.includes("oauth"), true);
      assert.deepEqual(page.services.map((item) => item.service), ["github", "shopee", "document_service"]);
      const shopee = await listServiceAccounts(actor(), "shopee");
      assert.ok(!("ok" in shopee));
      assert.equal(shopee.oauthSettings?.configurable, true);
      assert.equal(shopee.oauthSettings?.systemAvailable, false);
      assert.equal(JSON.stringify(shopee).includes("do-not-echo"), false);
      const shopeeFields = readClientConfigFields(shopeeDetail().oauthClientConfig);
      assert.deepEqual(shopee.oauthSettings?.clientConfigFields, shopeeFields);
      assert.equal(shopeeFields[0]?.connectOnly, false);
      assert.equal(shopeeFields[0]?.key, "partnerKey");
      assert.equal(shopeeFields[0]?.location, "secretExtra");
      assert.equal(shopeeFields[0]?.defaultValue, null);
      assert.equal(shopeeFields[0]?.inputType, "password");
      assert.equal(shopeeFields[1]?.key, "environment");
      assert.equal(shopeeFields[1]?.defaultValue, "production");
      assert.equal(shopeeFields[1]?.inputType, "text");
      assert.equal(readClientConfigFields(documentDetail().oauthClientConfig)[0]?.key, "appId");

      const started = await startRoute(
        new Request("http://localhost/connectors/github/oauth", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope: "team",
            returnUri: "https://evil.example/phish",
            alias: "waka_alias",
            teamName: "personal",
            authorizationOptionIds: ["read:user", "repo"],
            extra: { environment: "production" },
            secretExtra: { partnerKey: secret },
          }),
        }),
        { params: Promise.resolve({ orgId: orgA, service: "github" }) },
      );
      const text = await started.text();
      assert.equal(started.status, 200);
      assert.equal(text.includes(secret), false);
      const seen = calls[0] ?? {};
      assert.deepEqual(Object.keys(seen).sort(), ["providerConfigId", "returnUri", "userId"]);
      assert.equal(seen.userId, orgA);
      // Build the callback from the server's BETTER_AUTH_URL. The local .env may specify a port other than 3000.
      assert.equal(seen.returnUri, new URL("/connector/callback", process.env.BETTER_AUTH_URL).href);
      assert.equal(seen.alias, undefined);
      assert.equal(seen.authorizationOptionIds, undefined);
      assert.equal(seen.extra, undefined);
      assert.equal(seen.secretExtra, undefined);
      const shopeeStart = await startCatalogOAuth({ organizationId: orgA, userId: admin, role: "admin" }, "shopee", { scope: "team" });
      assert.deepEqual(shopeeStart, { ok: false, status: 409, error: "setup_required" });
      assert.equal(calls.length, 1);
      const row = await db.query.connection.findFirst({ where: { organizationId: orgA, provider: "github" } }).then(requireRow);
      assert.equal(JSON.stringify(row).includes(secret), false);
    } finally {
      await resetOrg(orgA);
    }
  });

  it("returns a sign-in started in the native client to the app's page, whatever address the request names", async (t) => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const events = captureProductEvents(t);
    setSessionResolverForTests(async () => admin);
    try {
      const start = async (query: string) => {
        const response = await startRoute(
          new Request(`http://localhost/connectors/github/oauth${query}`, { method: "POST", body: JSON.stringify({ scope: "personal", returnUri: "https://evil.example/phish" }) }),
          { params: Promise.resolve({ orgId: orgA, service: "github" }) },
        );
        assert.equal(response.status, 200);
        const link = fixture.recorded.filter((call) => call.method === "POST" && call.path === "/v1/saas/connected-accounts/link").at(-1);
        return { returnUri: link?.body?.returnUri, entry: ownProperties(await events.next()).entry_point };
      };
      const address = (path: string) => new URL(path, process.env.BETTER_AUTH_URL).href;
      assert.deepEqual(await start("?from=app"), { returnUri: address("/connect/app"), entry: "app" });
      assert.deepEqual(await start("?from=https://evil.example"), { returnUri: address("/connector/callback"), entry: "console" });
    } finally {
      await fixture.close();
      await resetOrg(orgA);
    }
  });

  it("starts GitHub from the server origin, confirms the stored request, and disconnects the account", async (t) => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const events = captureProductEvents(t);
    setSessionResolverForTests(async () => admin);
    const previousOrigin = process.env.BETTER_AUTH_URL;
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    try {
      const started = await startRoute(
        new Request("http://localhost/connectors/github/oauth", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope: "team",
            returnUri: "https://evil.example/phish",
            alias: "waka_alias",
            teamName: "personal",
            authorizationOptionIds: ["read:user", "repo"],
            extra: { environment: "production" },
            secretExtra: { partnerKey: "shopee-partner-secret-value" },
          }),
        }),
        { params: Promise.resolve({ orgId: orgA, service: "github" }) },
      );
      assert.equal(started.status, 200);
      const body = (await started.json()) as {
        authorizationUrl: string;
        connectionRequestId: string;
        connectionId: string;
        externalName: string;
      };
      assert.equal(new URL(body.authorizationUrl).protocol, "https:");
      assert.equal(body.externalName, `waka_${orgA}_github`);
      const link = fixture.recorded.find((call) => call.method === "POST" && call.path === "/v1/saas/connected-accounts/link");
      assert.equal(link?.body?.returnUri, "http://localhost:3000/connector/callback");
      assert.equal(link?.body?.userId, orgA);
      assert.equal(typeof link?.body?.providerConfigId, "string");
      assert.equal(link?.body?.alias, undefined);
      assert.equal(link?.body?.teamName, undefined);
      assert.equal(link?.body?.authorizationOptionIds, undefined);
      assert.equal(link?.body?.extra, undefined);
      assert.equal(link?.body?.secretExtra, undefined);
      assert.equal(JSON.stringify(body).includes("shopee-partner-secret-value"), false);

      const intent = await events.next();
      assert.equal(intent.event, "waka_connection_started");
      assert.deepEqual(ownProperties(intent), {
        source: "web", product: "waka", org_id: orgA, kind: "connector", provider_class: "catalog", method: "oauth", scope: "team", entry_point: "console",
      });

      // Hide new accounts while authorization is pending.
      const pending = await listConnectorCatalog({ organizationId: orgA, userId: member, role: "member" });
      assert.ok(!("ok" in pending));
      if ("ok" in pending) return;
      assert.deepEqual(pending.services.find((item) => item.service === "github")?.accounts, teamOnlyCounts(0));
      const stored = await db.query.connection.findFirst({ where: { id: body.connectionId } }).then(requireRow);
      assert.equal(stored.status, "pending");
      assert.equal(stored.accountLabel, null);
      assert.equal(stored.connectedByUserId, admin);
      assert.equal(stored.connectionRequestId, body.connectionRequestId);
      assert.equal(stored.connectedAccountId, null);
      assert.equal(typeof stored.providerConfigId, "string");
      assert.equal(stored.remoteProjectId, "proj_fixture");
      assert.equal(JSON.stringify(stored).includes("shopee-partner-secret-value"), false);

      // A mismatched external user invalidates the attempt and deletes its row.
      fixture.setConnectionRequest(body.connectionRequestId, { externalUserId: "org_other" });
      fixture.markConnected(body.connectionRequestId, "app_wrong");
      const mismatched = await listConnectorCatalog({ organizationId: orgA, userId: admin, role: "admin" });
      assert.ok(!("ok" in mismatched));
      if ("ok" in mismatched) return;
      assert.deepEqual(mismatched.services.find((item) => item.service === "github")?.accounts, teamOnlyCounts(0));
      assert.equal(await db.$count(tables.connection, eq(tables.connection.id, stored.id)), 0);

      const failed = await events.next();
      assert.deepEqual([failed.event, failed.properties.phase, failed.properties.reason], ["waka_connection_failed", "exchange", "identity"]);
      await events.none();

      // Retry with a matching user to create an account named for the remote account.
      const again = await startCatalogOAuth({ organizationId: orgA, userId: admin, role: "admin" }, "github", { scope: "team" });
      assert.ok(again.ok);
      if (!again.ok) return;
      fixture.markConnected(again.connectionRequestId, "app_org_a", "octocat");
      const active = await listConnectorCatalog({ organizationId: orgA, userId: admin, role: "admin" });
      assert.ok(!("ok" in active));
      if ("ok" in active) return;
      assert.equal(active.services[0]?.service, "github");
      assert.deepEqual(active.services[0]?.accounts, teamOnlyCounts(1));
      const activated = await db.query.connection.findFirst({ where: { id: again.connectionId } }).then(requireRow);
      assert.equal(activated.status, "active");
      assert.equal((await events.next()).event, "waka_connection_started");
      const connected = await events.next();
      assert.deepEqual([connected.event, connected.distinct_id], ["waka_connector_connected", admin]);
      assert.deepEqual(ownProperties(connected), { source: "web", product: "waka", org_id: orgA, connector: "github", auth: "oauth", scope: "team", reconnect: false });
      assert.equal(activated.connectedAccountId, "app_org_a");
      assert.equal(activated.accountLabel, "Admin's GitHub");

      const accounts = await listServiceAccounts({ organizationId: orgA, userId: member, role: "member" }, "github");
      assert.ok(!("ok" in accounts));
      if ("ok" in accounts) return;
      assert.equal(accounts.canManage, false);
      assert.equal(accounts.service.displayName, "GitHub");
      assert.deepEqual(
        accounts.accounts.map((row) => ({ ...row, addedAt: typeof row.addedAt })),
        [
          {
            id: again.connectionId,
            label: "Admin's GitHub",
            scope: "team",
            accessScope: "team",
            isOwner: false, department: null,
            sharedWith: [],
            sharedBy: null,
            canShareToTeam: false,
            commentRequests: null,
            allowExternalChannels: false,
            canManage: false,
            status: "active",
            adminApproval: null,
            addedBy: { id: admin, name: "Admin", email: `${admin}@example.com`, image: null },
            addedAt: "string",
          },
        ],
      );

      const disconnected = await disconnectServiceAccount({ organizationId: orgA, userId: admin, role: "admin" }, "github", again.connectionId);
      assert.equal(disconnected.ok, true);
      assert.deepEqual(fixture.deletedAppIds, ["app_org_a"]);
      assert.equal((await events.next()).event, "waka_connector_disconnected");
      await events.none();
      assert.equal(await db.$count(tables.connection, and(eq(tables.connection.organizationId, orgA), eq(tables.connection.provider, "github"))), 0);
    } finally {
      if (previousOrigin === undefined) delete process.env.BETTER_AUTH_URL;
      else process.env.BETTER_AUTH_URL = previousOrigin;
      await fixture.close();
      await resetOrg(orgA);
    }
  });

  it("keeps an API key out of the database, audit, response, and logs", async (t) => {
    const events = captureProductEvents(t);
    const secret = "sk-waka-c2-probe-secret-value";
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    setSessionResolverForTests(async () => admin);
    const logs: string[] = [];
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const previous = methods.map((name) => console[name]);
    for (const name of methods) {
      console[name] = (...args: unknown[]) => {
        logs.push(args.map((item) => String(item)).join(" "));
      };
    }
    try {
      const saved = await saveApiKey(
        new Request("http://localhost/connectors/notification_webhook/api-key", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope: "team", apiKey: secret, extra: { signingSecret: secret } }),
        }),
        { params: Promise.resolve({ orgId: orgA, service: "notification_webhook" }) },
      );
      const text = await saved.text();
      assert.equal(saved.status, 200);
      assert.equal(text.includes(secret), false);
      const row = await db.query.connection.findFirst({ where: { organizationId: orgA, provider: "notification_webhook" } }).then(requireRow);
      assert.equal(JSON.parse(text).connectionId, row.id);
      assert.equal(JSON.stringify(row).includes(secret), false);
      assert.ok(row.connectedAccountId);
      assert.equal(row.status, "active");
      assert.equal((await events.next()).event, "waka_connection_started");
      const connected = await events.next();
      assert.deepEqual([connected.event, connected.properties.auth], ["waka_connector_connected", "api_key"]);
      assert.equal(JSON.stringify(connected).includes(secret), false);
      assert.equal(logs.join("\n").includes(secret), false);
      const link = fixture.recorded.find((call) => call.method === "POST" && call.path === "/v1/saas/connected-accounts/api-key");
      assert.equal(link?.body?.alias, undefined);
      assert.equal(link?.body?.teamName, undefined);
      assert.equal(link?.body?.userId, orgA);
      assert.equal(link?.body?.apiKey, secret);

      fixture.failNextPost("/connected-accounts/api-key", secret, `leaked ${secret}`);
      const leaked = await saveApiKey(
        new Request("http://localhost/connectors/notification_webhook/api-key", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope: "team", apiKey: secret }),
        }),
        { params: Promise.resolve({ orgId: orgA, service: "notification_webhook" }) },
      );
      const leakedText = await leaked.text();
      assert.equal(leaked.status, 502);
      assert.equal(leakedText.includes(secret), false);
      assert.equal(JSON.parse(leakedText).error, "connector_failed");
      // A failed attempt to add an account leaves no row and preserves the existing account.
      assert.equal(await db.$count(tables.connection, and(eq(tables.connection.organizationId, orgA), eq(tables.connection.provider, "notification_webhook"))), 1);
    } finally {
      methods.forEach((name, index) => {
        console[name] = previous[index]!;
      });
      await fixture.close();
      await resetOrg(orgA);
    }
  });

  it("returns only useful, bounded credential refusal reasons to the submitting form", async (t) => {
    const events = captureProductEvents(t);
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    setSessionResolverForTests(async () => admin);
    const submit = async (message: string, custom = false, status = 403) => {
      const service = custom ? "notification_app" : "notification_webhook";
      const input = custom ? { values: { appId: "sample-id", appSecret: "sample-secret" } }
        : { apiKey: "sample-key", extra: { signingSecret: "sample-extra" } };
      fixture.failNextPost(custom ? "/connected-accounts/custom-credential" : "/connected-accounts/api-key", "provider_error", message, status);
      const response = await (custom ? saveCustom : saveApiKey)(
        new Request("http://localhost/connectors/" + service, { method: "POST", body: JSON.stringify({ scope: "team", ...input }) }),
        { params: Promise.resolve({ orgId: orgA, service }) },
      );
      const credential = status < 500;
      assert.equal(response.status, credential ? 422 : status);
      const started = await events.next();
      const failed = await events.next();
      assert.deepEqual([started.event, failed.event, failed.properties.reason],
        ["waka_connection_started", "waka_connection_failed", credential ? "credential" : "provider"]);
      assert.doesNotMatch(JSON.stringify([started, failed]), /Invalid API key|Missing permission|sample-(key|extra|id|secret)/);
      return response.json();
    };
    const refused = { error: "credential_rejected" };
    try {
      for (const message of ["", "   ", "401", "HTTP 403 Forbidden", "Request failed with status code 403", "Request failed.", "Connector request failed.", "provider_error"]) {
        assert.deepEqual(await submit(message), refused);
      }
      for (const value of ["sample-key", "sample-extra", "sample-id", "sample-secret"]) {
        assert.deepEqual(await submit(`Rejected ${value}`, value === "sample-id" || value === "sample-secret"), refused);
      }
      // A mistyped account address, such as a Freshdesk domain, answers 404.
      for (const message of ["", "Not Found", "HTTP 404: Not Found"]) assert.deepEqual(await submit(message, false, 404), refused);
      assert.deepEqual(await submit("Upstream unavailable", false, 502), { error: "provider_error" });
      assert.deepEqual(await submit("Invalid API key"), { ...refused, detail: "Invalid API key" });
      const reason = "Missing permission: " + "a".repeat(600);
      assert.deepEqual(await submit(reason.replace(": ", ":\r\n  "), true), { ...refused, detail: reason.slice(0, 500) });
    } finally {
      await fixture.close();
      await resetOrg(orgA);
    }
  });

  it("stores a custom credential app id and not the secret", async () => {
    const secret = "app-secret-c2-not-stored";
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    setSessionResolverForTests(async () => admin);
    try {
      const saved = await saveCustom(
        new Request("http://localhost/connectors/notification_app/custom", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope: "team", values: { appId: "cli_probe", appSecret: secret } }),
        }),
        { params: Promise.resolve({ orgId: orgA, service: "notification_app" }) },
      );
      const text = await saved.text();
      assert.equal(saved.status, 200);
      assert.equal(text.includes(secret), false);
      const row = await db.query.connection.findFirst({ where: { organizationId: orgA, provider: "notification_app" } }).then(requireRow);
      assert.equal(JSON.stringify(row).includes(secret), false);
      assert.equal(row.status, "active");
      const link = fixture.recorded.find((call) => call.method === "POST" && call.path === "/v1/saas/connected-accounts/custom-credential");
      assert.equal(link?.body?.alias, undefined);
      assert.equal(link?.body?.userId, orgA);
      assert.deepEqual(link?.body?.values, { appId: "cli_probe", appSecret: secret });
    } finally {
      await fixture.close();
      await resetOrg(orgA);
    }
  });

  it("connects two accounts of one service with distinct labels, renames them, and keeps each team's labels apart", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    setSessionResolverForTests(async () => admin);
    const actorA = { organizationId: orgA, userId: admin, role: "admin" as const };
    try {
      const first = await saveCatalogApiKey(actorA, "notification_webhook", { apiKey: "key-one", scope: "team" });
      const second = await saveCatalogApiKey(actorA, "notification_webhook", { apiKey: "key-two", scope: "team" });
      assert.ok(first.ok && second.ok);
      if (!first.ok || !second.ok) return;
      assert.notEqual(first.connectionId, second.connectionId);
      // Default to the creator and service names, ignoring the remote name. Add a number on collision.
      assert.equal(first.label, "Admin's Notification Webhook");
      assert.equal(second.label, "Admin's Notification Webhook 2");
      const rows = await db.query.connection.findMany({ where: { organizationId: orgA, provider: "notification_webhook" }, orderBy: { createdAt: "asc" } });
      assert.equal(rows.length, 2);
      assert.notEqual(rows[0]?.connectedAccountId, rows[1]?.connectedAccountId);

      const page = await listConnectorCatalog(actorA);
      assert.ok(!("ok" in page));
      if ("ok" in page) return;
      assert.deepEqual(page.services.find((item) => item.service === "notification_webhook")?.accounts, teamOnlyCounts(2));

      // Rename through the admin-only route. Duplicates return label_taken, and empty or overlong names return invalid_input.
      const rename = (id: string, label: unknown) =>
        renameRoute(
          new Request(`http://localhost/connectors/notification_webhook/accounts/${id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ label }),
          }),
          { params: Promise.resolve({ orgId: orgA, service: "notification_webhook", id }) },
        );
      const renamed = await rename(first.connectionId, "  US   store ");
      assert.equal(renamed.status, 200);
      assert.deepEqual(await renamed.json(), { label: "US store" });
      const taken = await rename(second.connectionId, "US store");
      assert.equal(taken.status, 409);
      assert.equal((await taken.json()).error, "label_taken");
      assert.equal((await rename(second.connectionId, "   ")).status, 400);
      assert.equal((await rename(second.connectionId, "x".repeat(41))).status, 400);
      assert.equal((await rename("missing", "EU store")).status, 404);
      setSessionResolverForTests(async () => member);
      assert.equal((await rename(second.connectionId, "EU store")).status, 403);
      setSessionResolverForTests(async () => admin);
      assert.equal((await rename(second.connectionId, "EU store")).status, 200);
      // Another team can reuse the name. Account routes cannot access another team's rows.
      await db
        .insert(tables.connection)
        .values({
          organizationId: orgB,
          remoteUserId: orgB,
          provider: "notification_webhook",
          accountLabel: "US store",
          status: "active",
        });
      const otherRow = await db.query.connection.findFirst({ where: { organizationId: orgB } }).then(requireRow);
      assert.equal((await rename(otherRow.id, "hijack")).status, 404);
      assert.equal((await db.query.connection.findFirst({ where: { id: otherRow.id } }).then(requireRow)).accountLabel, "US store");

      const accounts = await listServiceAccounts(actorA, "notification_webhook");
      assert.ok(!("ok" in accounts));
      if ("ok" in accounts) return;
      assert.deepEqual(accounts.accounts.map((row) => row.label), ["EU store", "US store"]);

      // Disconnect one account and keep the other.
      const removed = await removeRoute(
        new Request(`http://localhost/connectors/notification_webhook/accounts/${second.connectionId}`, { method: "DELETE" }),
        { params: Promise.resolve({ orgId: orgA, service: "notification_webhook", id: second.connectionId }) },
      );
      assert.equal(removed.status, 200);
      const left = await db.query.connection.findMany({ where: { organizationId: orgA, provider: "notification_webhook" } });
      assert.deepEqual(left.map((row) => row.accountLabel), ["US store"]);
      assert.deepEqual(fixture.deletedAppIds, [rows[1]?.connectedAccountId]);
    } finally {
      await fixture.close();
      await resetOrg(orgA);
      await resetOrg(orgB);
    }
  });

  it("names a new account before sign-in and refuses a name already used in the team before any remote call", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    setSessionResolverForTests(async () => admin);
    const previousOrigin = process.env.BETTER_AUTH_URL;
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    const post = (route: typeof saveApiKey, service: string, body: unknown, user = admin) => {
      setSessionResolverForTests(async () => user);
      return route(
        new Request(`http://localhost/connectors/${service}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        { params: Promise.resolve({ orgId: orgA, service }) },
      );
    };
    const calls = () => fixture.recorded.length;
    const rows = () => db.$count(tables.connection, eq(tables.connection.organizationId, orgA));
    try {
      // API key: the chosen name replaces the generated one, normalized like a rename.
      const named = await post(saveApiKey, "notification_webhook", { apiKey: "key-one", scope: "team", label: "  Support   inbox " });
      assert.equal(named.status, 200);
      assert.equal((await named.json()).label, "Support inbox");
      // No label: the generated name is unchanged.
      const plain = await post(saveApiKey, "notification_webhook", { apiKey: "key-two", scope: "team" });
      assert.equal((await plain.json()).label, "Admin's Notification Webhook");

      // A taken name, in any scope and by any member, is refused before OOMOL or a new row.
      const beforeCalls = calls();
      const beforeRows = await rows();
      for (const [route, service, body, user] of [
        [saveApiKey, "notification_webhook", { apiKey: "k", scope: "team", label: "Support inbox" }, admin],
        [saveApiKey, "notification_webhook", { apiKey: "k", scope: "personal", label: "Support inbox" }, member],
        [saveCustom, "notification_webhook", { values: { token: "t" }, scope: "team", label: "Support inbox" }, admin],
        [startRoute, "notification_webhook", { scope: "team", label: "Support inbox" }, admin],
      ] as const) {
        const taken = await post(route, service, body, user);
        assert.equal(taken.status, 409);
        assert.equal((await taken.json()).error, "label_taken");
      }
      assert.equal(calls(), beforeCalls, "no remote call");
      assert.equal(await rows(), beforeRows, "no attempt row");
      // The same name is free in another service.
      await db.insert(tables.connection).values({ organizationId: orgA, remoteUserId: orgA, provider: "github", accountLabel: "Support inbox", status: "active" });
      const otherService = await post(saveApiKey, "notification_webhook", { apiKey: "k", scope: "team", label: "Other service" });
      assert.equal(otherService.status, 200);

      // Invalid names are rejected the way a rename rejects them, before any remote call.
      const invalidCalls = calls();
      const invalidRows = await rows();
      for (const label of ["   ", "x".repeat(41), "bad\u0007name", 7, null]) {
        const rejected = await post(saveApiKey, "notification_webhook", { apiKey: "k", scope: "team", label });
        assert.equal(rejected.status, 400, JSON.stringify(label));
        assert.equal((await rejected.json()).error, "invalid_input");
      }
      assert.equal(calls(), invalidCalls);
      assert.equal(await rows(), invalidRows);

      // OAuth: a taken name is refused at start, before the authorization link or an attempt row.
      const oauthCalls = calls();
      const oauthRows = await rows();
      const refused = await startCatalogOAuth(actor(), "github", { scope: "team", label: "Support inbox" });
      assert.deepEqual(refused, { ok: false, status: 409, error: "label_taken" });
      assert.equal(calls(), oauthCalls);
      assert.equal(await rows(), oauthRows);
      assert.deepEqual(await startCatalogOAuth(actor(), "github", { scope: "team", label: "   " }), { ok: false, status: 400, error: "invalid_input" });
      // A free name starts as usual. The server does not store it; the page renames after the sign-in is confirmed.
      const started = await startCatalogOAuth(actor(), "github", { scope: "team", label: "Sales GitHub" });
      assert.ok(started.ok);
      if (!started.ok) return;
      assert.equal((await db.query.connection.findFirst({ where: { id: started.connectionId } }).then(requireRow)).accountLabel, null);
      fixture.markConnected(started.connectionRequestId, "app_gh", "octocat");
      await listConnectorCatalog(actor());
      const active = await db.query.connection.findFirst({ where: { id: started.connectionId } }).then(requireRow);
      assert.equal(active.status, "active");
      assert.equal(active.accountLabel, "Admin's GitHub", "default name until the page applies the chosen one");
      const renamedAfter = await renameServiceAccount(actor(), "github", started.connectionId, "Sales GitHub");
      assert.deepEqual(renamedAfter, { ok: true, label: "Sales GitHub" });

      // Reconnect keeps its name and takes no label.
      const keep = await startCatalogOAuth(actor(), "github", { connectionId: started.connectionId });
      assert.ok(keep.ok);
      assert.equal((await db.query.connection.findFirst({ where: { id: started.connectionId } }).then(requireRow)).accountLabel, "Sales GitHub");
      assert.deepEqual(await startCatalogOAuth(actor(), "github", { connectionId: started.connectionId, label: "Renamed" }), { ok: false, status: 400, error: "invalid_input" });
      const support = await db.query.connection.findFirst({ where: { organizationId: orgA, accountLabel: "Support inbox" } }).then(requireRow);
      assert.deepEqual(
        await saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "k", connectionId: support.id, label: "Renamed" }),
        { ok: false, status: 400, error: "invalid_input" },
      );
    } finally {
      process.env.BETTER_AUTH_URL = previousOrigin;
      await fixture.close();
      await resetOrg(orgA);
    }
  });

  it("numbers a chosen name instead of failing when it is taken between the check and the activation", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    try {
      const save = () => saveCatalogApiKey(actor(), "notification_webhook", { apiKey: "key", scope: "team", label: "Shared name" });
      const held = fixture.holdNext((call) => call.method === "POST" && call.path === "/v1/saas/connected-accounts/api-key");
      const first = save();
      await held.entered;
      const second = await save();
      held.release();
      assert.deepEqual([await first, second].map((row) => row.ok && row.label), ["Shared name 2", "Shared name"]);
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("reconnects an expired account in place, keeping its label and recording who reconnected it", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const actorA = { organizationId: orgA, userId: admin, role: "admin" as const };
    const other = randomUUID();
    await db.insert(tables.user).values({ id: other, name: "Other Admin", email: `${other}@example.com` });
    try {
      const first = await saveCatalogApiKey(actorA, "notification_webhook", { apiKey: "key-one", scope: "team" });
      assert.ok(first.ok);
      if (!first.ok) return;
      await db
        .update(tables.connection)
        .set({ accountLabel: "US store", status: "expired" })
        .where(eq(tables.connection.id, first.connectionId))
        .returning()
        .then(([row]) => requireRow(row));
      const before = await db.query.connection.findFirst({ where: { id: first.connectionId } }).then(requireRow);
      const expired = await listServiceAccounts(actorA, "notification_webhook");
      assert.ok(!("ok" in expired));
      if ("ok" in expired) return;
      assert.equal(expired.accounts[0]?.status, "expired");
      assert.deepEqual(expired.service.accounts, { active: 0, reconnecting: 0, expired: 1 });

      // Reconnect in place, preserving the name and revoking the old remote account.
      const again = await saveCatalogApiKey({ ...actorA, userId: other }, "notification_webhook", {
        apiKey: "key-renewed",
        connectionId: first.connectionId,
      });
      assert.ok(again.ok);
      if (!again.ok) return;
      assert.equal(again.connectionId, first.connectionId);
      assert.equal(again.label, "US store");
      const after = await db.query.connection.findFirst({ where: { id: first.connectionId } }).then(requireRow);
      assert.equal(after.status, "active");
      assert.equal(after.accountLabel, "US store");
      assert.equal(after.connectedByUserId, other);
      assert.notEqual(after.connectedAccountId, before.connectedAccountId);
      assert.deepEqual(fixture.deletedAppIds, [before.connectedAccountId]);
      assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgA)), 1);

      // A failed OAuth reconnect returns the existing account to expired.
      const oauth = await startCatalogOAuth(actorA, "github", { scope: "team" });
      assert.ok(oauth.ok);
      if (!oauth.ok) return;
      fixture.markConnected(oauth.connectionRequestId, "app_gh", "octocat");
      await listConnectorCatalog(actorA);
      const restart = await startCatalogOAuth(actorA, "github", { connectionId: oauth.connectionId });
      assert.ok(restart.ok);
      if (!restart.ok) return;
      assert.equal(restart.connectionId, oauth.connectionId);
      const pendingAccounts = await listServiceAccounts(actorA, "github");
      assert.ok(!("ok" in pendingAccounts));
      if ("ok" in pendingAccounts) return;
      // A reconnect in progress cannot run yet, but it is reconnecting, not expired: the page offers no second
      // sign-in that would restart it, and the catalog still lists the service as connected.
      assert.deepEqual(pendingAccounts.accounts.map((row) => [row.label, row.status]), [["Admin's GitHub", "reconnecting"]]);
      assert.deepEqual(pendingAccounts.service.accounts, { active: 0, reconnecting: 1, expired: 0 });
      const reconnecting = await listConnectorCatalog(actorA);
      assert.ok(!("ok" in reconnecting));
      if ("ok" in reconnecting) return;
      assert.deepEqual(reconnecting.services.find((item) => item.service === "github")?.accounts, teamOnlyCounts(0, 1));
      fixture.setConnectionRequest(restart.connectionRequestId, { status: "failed" });
      await listConnectorCatalog(actorA);
      const failed = await db.query.connection.findFirst({ where: { id: oauth.connectionId } }).then(requireRow);
      assert.equal(failed.status, "expired");
      assert.equal(failed.accountLabel, "Admin's GitHub");

      // A reconnect left unfinished past ATTEMPT_TTL_MS is abandoned: the page shows it expired, so it can be reconnected.
      const abandoned = await startCatalogOAuth(actorA, "github", { connectionId: oauth.connectionId });
      assert.ok(abandoned.ok);
      if (!abandoned.ok) return;
      await db.execute(sql`update connection set "updatedAt" = ${new Date(Date.now() - ATTEMPT_TTL_MS - 60_000).toISOString()} where id = ${oauth.connectionId}`);
      const stale = await listServiceAccounts(actorA, "github");
      assert.ok(!("ok" in stale));
      if ("ok" in stale) return;
      assert.deepEqual(stale.accounts.map((row) => [row.label, row.status]), [["Admin's GitHub", "expired"]]);

      // Reconnection rejects account IDs from a different service or team.
      assert.deepEqual(await saveCatalogApiKey(actorA, "notification_webhook", { apiKey: "k", connectionId: oauth.connectionId }), {
        ok: false,
        status: 404,
        error: "not_found",
      });
      assert.deepEqual(
        await saveCatalogApiKey({ organizationId: orgB, userId: admin, role: "admin" }, "notification_webhook", {
          apiKey: "k",
          connectionId: first.connectionId,
        }),
        { ok: false, status: 404, error: "not_found" },
      );
    } finally {
      await fixture.close();
      await resetOrg(orgA);
      await db.delete(tables.user).where(eq(tables.user.id, other));
    }
  });

  it("drops an abandoned new-account attempt after the attempt window", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const actorA = { organizationId: orgA, userId: admin, role: "admin" as const };
    try {
      const started = await startCatalogOAuth(actorA, "github", { scope: "team" });
      assert.ok(started.ok);
      if (!started.ok) return;
      await listConnectorCatalog(actorA);
      assert.equal(await db.$count(tables.connection, eq(tables.connection.id, started.connectionId)), 1);
      await db.execute(sql`UPDATE "connection" SET "updatedAt" = now() - interval '2 hours' WHERE id = ${started.connectionId}`);
      await listConnectorCatalog(actorA);
      assert.equal(await db.$count(tables.connection, eq(tables.connection.id, started.connectionId)), 0);
    } finally {
      await fixture.close();
      await resetOrg(orgA);
    }
  });

  it("lets two first connection starts create two separate attempts", async () => {
    const organizationId = randomUUID();
    const fixture = new CatalogTeamFixture();
    await db.insert(tables.organization).values({ id: organizationId, name: "Race", slug: `race-${organizationId.slice(0, 8)}` });
    await bindFixture(fixture);
    try {
      const actor = { organizationId, userId: admin, role: "admin" as const };
      const results = await Promise.all([startCatalogOAuth(actor, "github", { scope: "team" }), startCatalogOAuth(actor, "github", { scope: "team" })]);
      assert.ok(results.every((result) => result.ok));
      assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, organizationId)), 2);
      for (const result of results) if (result.ok) fixture.markConnected(result.connectionRequestId, `app_${result.connectionId}`);
      await listConnectorCatalog(actor);
      const labels = (await db.query.connection.findMany({ where: { organizationId }, orderBy: { accountLabel: "asc" } })).map(
        (row) => row.accountLabel,
      );
      assert.deepEqual(labels, ["Admin's GitHub", "Admin's GitHub 2"]);
    } finally {
      await fixture.close();
      await cleanupOrg(organizationId);
    }
  });

  it("does not let a late confirmation revive a disconnected account", async () => {
    const organizationId = randomUUID();
    const actor = { organizationId, userId: admin, role: "admin" as const };
    const fixture = new CatalogTeamFixture();
    await db.insert(tables.organization).values({ id: organizationId, name: "Late", slug: `late-${organizationId.slice(0, 8)}` });
    await bindFixture(fixture);
    try {
      const started = await startCatalogOAuth(actor, "github", { scope: "team" });
      assert.ok(started.ok);
      if (!started.ok) return;
      fixture.markConnected(started.connectionRequestId, "app_first");
      await listConnectorCatalog(actor);
      const restart = await startCatalogOAuth(actor, "github", { connectionId: started.connectionId });
      assert.ok(restart.ok);
      if (!restart.ok) return;
      fixture.markConnected(restart.connectionRequestId, "app_late");
      const held = fixture.holdNext((call) => call.method === "GET" && call.path.startsWith("/v1/saas/connection-requests/"));
      const pending = listConnectorCatalog(actor);
      await held.entered;
      const disconnected = await disconnectServiceAccount(actor, "github", started.connectionId);
      assert.equal(disconnected.ok, true);
      held.release();
      await pending;
      assert.equal(await db.$count(tables.connection, and(eq(tables.connection.organizationId, organizationId), eq(tables.connection.provider, "github"))), 0);
      // A late confirmation matches no row. Revoke the new remote account to avoid an orphan.
      assert.ok(fixture.deletedAppIds.includes("app_late"));
    } finally {
      await fixture.close();
      await cleanupOrg(organizationId);
    }
  });

  it("does not let an old confirmation overwrite a restart", async () => {
    const organizationId = randomUUID();
    const actor = { organizationId, userId: admin, role: "admin" as const };
    const fixture = new CatalogTeamFixture();
    await db.insert(tables.organization).values({ id: organizationId, name: "Restart", slug: `restart-${organizationId.slice(0, 8)}` });
    await bindFixture(fixture);
    try {
      const first = await startCatalogOAuth(actor, "github", { scope: "team" });
      assert.ok(first.ok);
      if (!first.ok) return;
      fixture.markConnected(first.connectionRequestId, "app_first");
      await listConnectorCatalog(actor);
      const started = await startCatalogOAuth(actor, "github", { connectionId: first.connectionId });
      assert.ok(started.ok);
      if (!started.ok) return;
      fixture.markConnected(started.connectionRequestId, "app_old");
      const held = fixture.holdNext((call) => call.method === "GET" && call.path.startsWith("/v1/saas/connection-requests/"));
      const pending = listConnectorCatalog(actor);
      await held.entered;
      const restarted = await startCatalogOAuth(actor, "github", { connectionId: first.connectionId });
      assert.ok(restarted.ok);
      if (!restarted.ok) return;
      held.release();
      await pending;
      const row = await db.query.connection.findFirst({ where: { id: first.connectionId } }).then(requireRow);
      assert.equal(row.connectionRequestId, restarted.connectionRequestId);
      assert.equal(row.status, "pending");
      assert.equal(row.connectedAccountId, null);
      assert.ok(fixture.deletedAppIds.includes("app_old"));
    } finally {
      await fixture.close();
      await cleanupOrg(organizationId);
    }
  });

  it("does not let a superseded start claim the next attempt", async () => {
    const organizationId = randomUUID();
    const actor = { organizationId, userId: admin, role: "admin" as const };
    const fixture = new CatalogTeamFixture();
    await db.insert(tables.organization).values({ id: organizationId, name: "Supersede", slug: `super-${organizationId.slice(0, 8)}` });
    await bindFixture(fixture);
    const account = await startCatalogOAuth(actor, "github", { scope: "team" });
    assert.ok(account.ok);
    if (!account.ok) return;
    fixture.markConnected(account.connectionRequestId, "app_supersede");
    await listConnectorCatalog(actor);
    const target = { connectionId: account.connectionId };
    const first = fixture.holdNext((call) => call.method === "POST" && call.path === "/v1/saas/connected-accounts/link");
    const startA = startCatalogOAuth(actor, "github", target);
    let startB: ReturnType<typeof startCatalogOAuth> | undefined;
    let second: { entered: Promise<void>; release: () => void } | undefined;
    try {
      await first.entered;
      second = fixture.holdNext((call) => call.method === "POST" && call.path === "/v1/saas/connected-accounts/link");
      startB = startCatalogOAuth(actor, "github", target);
      await second.entered;
      const duringB = await db.query.connection.findFirst({ where: { id: account.connectionId } }).then(requireRow);
      assert.equal(duringB.status, "pending");
      assert.equal(duringB.connectionRequestId, null);
      first.release();
      const resultA = await startA;
      assert.equal(resultA.ok, false);
      if (!resultA.ok) assert.equal(resultA.error, "connection_changed");
      const afterA = await db.query.connection.findFirst({ where: { id: account.connectionId } }).then(requireRow);
      assert.equal(afterA.connectionRequestId, null);
      assert.equal(afterA.status, "pending");
      second.release();
      const resultB = await startB;
      assert.equal(resultB.ok, true);
      if (!resultB.ok) return;
      const row = await db.query.connection.findFirst({ where: { id: account.connectionId } }).then(requireRow);
      assert.equal(row.connectionRequestId, resultB.connectionRequestId);
      fixture.markConnected(fixture.oauthRequestIds[1]!, "app_prior_attempt");
      await listConnectorCatalog(actor);
      assert.equal((await db.query.connection.findFirst({ where: { id: account.connectionId } }).then(requireRow)).connectedAccountId, null);
    } finally {
      first.release();
      second?.release();
      await Promise.allSettled([startA, startB]);
      await fixture.close();
      await cleanupOrg(organizationId);
    }
  });

  it("removes access before remote disconnect and leaves a newly connected account intact", async () => {
    const organizationId = randomUUID();
    const actor = { organizationId, userId: admin, role: "admin" as const };
    const fixture = new CatalogTeamFixture();
    await db.insert(tables.organization).values({ id: organizationId, name: "Revoke", slug: `revoke-${organizationId.slice(0, 8)}` });
    await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId: admin, role: "admin" });
    await bindFixture(fixture);
    let delayed: ReturnType<typeof disconnectServiceAccount> | undefined;
    let held: { entered: Promise<void>; release: () => void } | undefined;
    try {
      const started = await startCatalogOAuth(actor, "github", { scope: "team" });
      assert.ok(started.ok);
      if (!started.ok) return;
      fixture.markConnected(started.connectionRequestId, "app_disconnect_old");
      await listConnectorCatalog(actor);
      held = fixture.holdNext((call) => call.method === "DELETE");
      delayed = disconnectServiceAccount(actor, "github", started.connectionId);
      await held.entered;
      assert.equal(await db.query.connection.findFirst({ where: { id: started.connectionId } }).then((row) => row ?? null), null);
      const queued = await db.query.connectorRevocation.findFirst({ where: { userId: organizationId, connectedAccountId: "app_disconnect_old" } }).then(requireRow);
      assert.equal(queued.remoteProjectId, fixture.projectClient().projectId);
      assert.deepEqual(await updateServiceAccountScope(actor, "github", started.connectionId, "personal", "team"), { ok: false, status: 404, error: "not_found" });
      assert.deepEqual(await startCatalogOAuth(actor, "github", { connectionId: started.connectionId }), { ok: false, status: 404, error: "not_found" });
      const newest = await startCatalogOAuth(actor, "github", { scope: "team" });
      assert.ok(newest.ok);
      if (!newest.ok) return;
      fixture.markConnected(newest.connectionRequestId, "app_disconnect_new");
      await listConnectorCatalog(actor);
      held.release();
      const removed = await delayed;
      assert.deepEqual(removed, { ok: true });
      const after = await db.query.connection.findFirst({ where: { id: newest.connectionId } }).then(requireRow);
      assert.equal(after.status, "active");
      assert.equal(after.connectedAccountId, "app_disconnect_new");
      assert.equal(fixture.hasApp("app_disconnect_new"), true);
    } finally {
      held?.release();
      await Promise.allSettled([delayed]);
      await fixture.close();
      await cleanupOrg(organizationId);
    }
  });

  it("keeps a durable revocation when remote disconnect fails after local removal", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    try {
      const created = await startCatalogOAuth(actor(), "github", { scope: "personal" });
      assert.ok(created.ok);
      const accountId = `app_${randomUUID()}`;
      fixture.markConnected(created.connectionRequestId, accountId);
      await listServiceAccounts(actor(), "github");
      const before = await db.query.connection.findFirst({ where: { id: created.connectionId } }).then(requireRow);
      assert.ok((await updateServiceAccountScope(actor(), "github", created.connectionId, "team", "personal")).ok);
      const project = fixture.projectClient();
      const attempts: Parameters<typeof project.disconnect>[0][] = [];
      project.disconnect = async (input) => {
        attempts.push(input);
        throw new Error("network unavailable");
      };
      setOomolProjectClientForTests(project);
      assert.deepEqual(await disconnectServiceAccount(actor(), "github", created.connectionId), { ok: true });
      assert.equal(await db.query.connection.findFirst({ where: { id: created.connectionId } }).then((row) => row ?? null), null);
      const accounts = await listServiceAccounts(actor(), "github");
      assert.ok(!("ok" in accounts));
      assert.equal(accounts.accounts.length, 0);
      const identity = { userId: before.remoteUserId, providerConfigId: before.providerConfigId, connectedAccountId: accountId };
      assert.deepEqual(attempts, [identity]);
      assert.equal(fixture.hasApp(accountId), true, "remote authorization remains for the queued retry");
      const queued = await db.query.connectorRevocation.findMany({ where: { connectedAccountId: accountId } });
      assert.equal(queued.length, 1, "the delete trigger enqueues exactly once");
      assert.deepEqual(
        { userId: queued[0].userId, providerConfigId: queued[0].providerConfigId, connectedAccountId: queued[0].connectedAccountId, remoteProjectId: queued[0].remoteProjectId },
        { ...identity, remoteProjectId: before.remoteProjectId },
      );
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("sends the same popularity order to every team, connected or not, and ignores query params", async () => {
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    const popular = ["github", "quickbooks", "shopee", "document_service", "notification_app", "notification_webhook"];
    try {
      await db.insert(tables.connection).values({
        organizationId: orgA, provider: "notification_app", accountLabel: "Alerts", status: "active",
        remoteUserId: orgA, connectedAccountId: randomUUID(), providerConfigId: "pc", remoteProjectId: "project",
      });
      const catalog = await listConnectorCatalog(actor());
      assert.ok(!("ok" in catalog));
      assert.deepEqual(catalog.services.map((item) => item.service), popular);
      assert.equal(catalog.services.find((item) => item.service === "notification_app")?.accounts.active, 1);

      setSessionResolverForTests(async () => admin);
      const routed = await listRoute(new Request("http://localhost/connectors?q=unmatched&category=missing&page=99&sort=name"), {
        params: Promise.resolve({ orgId: orgA }),
      });
      assert.equal(routed.status, 200);
      assert.deepEqual(await routed.json(), catalog);
    } finally { await fixture.close(); await resetOrg(orgA); }
  });

  it("fails closed when production has no canonical origin", async () => {
    const env = process.env as Record<string, string | undefined>;
    const previousNode = env.NODE_ENV;
    const previousOrigin = env.BETTER_AUTH_URL;
    env.NODE_ENV = "production";
    delete env.BETTER_AUTH_URL;
    const fixture = new CatalogTeamFixture();
    await bindFixture(fixture);
    try {
      const started = await startCatalogOAuth({ organizationId: orgA, userId: admin, role: "admin" }, "github", { scope: "team" });
      assert.equal(started.ok, false);
      if (!started.ok) {
        assert.equal(started.status, 500);
        assert.equal(started.error, "canonical_origin_missing");
      }
      const input = { clientId: "test-client", clientSecret: "test-secret", scopes: [] };
      assert.deepEqual(await saveOAuthApplication(actor(), "github", input), { ok: false, status: 503, error: "canonical_origin_missing" });
      env.BETTER_AUTH_URL = "http://waka.example";
      assert.deepEqual(await saveOAuthApplication(actor(), "github", input), { ok: false, status: 503, error: "canonical_origin_invalid" });
      assert.equal(fixture.recorded.filter((call) => call.method === "POST").length, 0);
    } finally {
      if (previousNode === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = previousNode;
      if (previousOrigin === undefined) delete env.BETTER_AUTH_URL;
      else env.BETTER_AUTH_URL = previousOrigin;
      await fixture.close();
    }
  });

  it("offers oauth only for a configured system client without per-org fields", async () => {
    assert.equal(connectModes(policyDetail("default_only", true)).includes("oauth"), true);
    assert.equal(connectModes(policyDetail("default_only", true)).includes("setup_required"), false);
    assert.equal(connectModes(policyDetail("user_required", true)).includes("oauth"), false);
    assert.equal(connectModes(policyDetail("user_required", true)).includes("setup_required"), true);
    assert.equal(connectModes(policyDetail("user_required", false)).includes("setup_required"), true);
    assert.equal(connectModes(policyDetail("user_required", false)).includes("oauth"), false);
    const optionalOnlyDetail: ServiceDetail = {
      ...policyDetail("default_only", true),
      oauthClientConfig: {
        service: "custom_oauth",
        clientConfigPolicy: "default_only",
        configured: true,
        nextConnectSource: "default",
        clientConfigFields: [
          { key: "loginUrl", label: "Login URL", location: "extra", inputType: "text", required: false, defaultValue: "login" },
        ],
      } as ServiceDetail["oauthClientConfig"],
    };
    assert.equal(connectModes(optionalOnlyDetail).includes("oauth"), true);
    assert.equal(connectModes(optionalOnlyDetail).includes("setup_required"), false);

    let starts = 0;
    setOomolTeamClientForTests({
      async listServices() {
        return { services: [summary("document_service", "Document Service")], totalCount: 1 };
      },
      async getService() {
        return policyDetail("user_required", true);
      },
    });
    setOomolProjectClientForTests(
      scriptedProject({
        link(input) {
          starts += 1;
          return saasInitiated(input);
        },
      }),
    );
    const blocked = await startCatalogOAuth(actor(), "document_service", { scope: "team" });
    assert.deepEqual(blocked, { ok: false, status: 409, error: "setup_required" });
    assert.equal(starts, 0);

    setOomolTeamClientForTests({
      async listServices() {
        return { services: [summary("github", "GitHub")], totalCount: 1 };
      },
      async getService() {
        return policyDetail("default_only", true, "github");
      },
    });
    const ready = await startCatalogOAuth(actor(), "github", { scope: "team" });
    assert.equal(ready.ok, true);
    assert.equal(starts, 1);
  });

  it("stores a long local name for a UUID org and cloudflare_browser_rendering", async () => {
    const calls: Array<Record<string, unknown>> = [];
    setOomolTeamClientForTests({
      async listServices() {
        return { services: [], totalCount: 0 };
      },
      async getService() {
        return cloudflareDetail();
      },
    });
    setOomolProjectClientForTests(
      scriptedProject({
        link(input) {
          calls.push(input);
          return saasInitiated(input, "req_cf");
        },
        connectApiKey(input) {
          calls.push(input);
          return saasAccount(input, "app_cf", "fixture-account");
        },
      }),
    );
    const expected = orgConnectionExternalName(orgA, "cloudflare_browser_rendering");
    assert.ok(expected.length > 64);
    const started = await startCatalogOAuth(actor(), "cloudflare_browser_rendering", { scope: "team" });
    assert.equal(started.ok, true);
    if (started.ok) assert.equal(started.externalName, expected);
    assert.equal("alias" in (calls[0] ?? {}), false);
    const saved = await saveCatalogApiKey(actor(), "cloudflare_browser_rendering", { apiKey: "cf-test-key", scope: "team" });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.equal(saved.externalName, expected);
    const row = await db.query.connection.findFirst({ where: { id: saved.connectionId } }).then(requireRow);
    assert.equal(row.connectedAccountId, "app_cf");
    assert.equal(row.accountLabel, "Admin's Cloudflare Browser Rendering");
    assert.equal(calls.some((call) => "alias" in call), false);
    assert.equal(calls[1]?.userId, orgA);
    assert.equal(calls[1]?.apiKey, "cf-test-key");
  });

  it("keeps Shopify per-connection fields out of application setup and does not start OAuth", async () => {
    const calls: Array<Record<string, unknown>> = [];
    setOomolTeamClientForTests({
      async listServices() {
        return { services: [summary("shopify", "Shopify")], totalCount: 1 };
      },
      async getService() {
        return shopifyDetail(true);
      },
    });
    setOomolProjectClientForTests(
      scriptedProject({
        link(input) {
          calls.push(input);
          return saasInitiated(input, "req_shopify");
        },
      }),
    );
    const accountPage = await listServiceAccounts(actor(), "shopify");
    assert.ok(!("ok" in accountPage));
    const scopes = accountPage.service.clientConfigFields.find((field) => field.key === "requestedScopes");
    const domain = accountPage.service.clientConfigFields.find((field) => field.key === "shopDomain");
    assert.equal(scopes?.inputType, "string_array");
    assert.deepEqual(scopes?.defaultValue, [...SHOPIFY_REQUESTED_SCOPES]);
    assert.equal(domain?.inputType, "text");
    assert.equal(domain?.placeholder, "acme.myshopify.com");
    assert.equal(domain?.connectOnly, true);
    assert.equal(scopes?.connectOnly, true);
    assert.equal(accountPage.oauthSettings?.configurable, false);
    assert.deepEqual(accountPage.oauthSettings?.clientConfigFields, []);
    assert.deepEqual(await saveOAuthApplication(actor(), "shopify", { clientId: "id", clientSecret: "fixture", scopes: [] }),
      { ok: false, status: 409, error: "oauth_fields_unsupported" });
    assert.equal(accountPage.service.modes.includes("oauth"), false);
    assert.equal(accountPage.service.modes.includes("setup_required"), true);
    assert.equal(accountPage.service.modes.includes("api_key"), true);

    const started = await startCatalogOAuth(actor(), "shopify", { scope: "team" });
    assert.deepEqual(started, { ok: false, status: 409, error: "setup_required" });
    assert.equal(calls.length, 0);
  });

  it("lists connectable, configurable and connected services with ordered category counts", async () => {
    const entry = (service: string, category: string, authTypes: string[]) => ({
      ...summary(service, service),
      categories: [{ id: category, displayName: category }],
      authTypes,
    });
    setOomolTeamClientForTests({
      async listServices() {
        return {
          services: [
            entry("devtool", "developer_tools", ["api_key"]),
            entry("ads", "marketing", ["oauth2"]),
            entry("needs_setup", "marketing", ["oauth2"]),
            entry("public_api", "data", ["no_auth"]),
            entry("cloud_sts", "security", ["federated"]),
            {
              ...entry("shop", "cross_border_ecommerce", ["custom_credential"]),
              categories: [{ id: "data", displayName: "Data" }, { id: "cross_border_ecommerce", displayName: "E-commerce" }],
              description: "  Shop summary  ",
            },
            entry("ledger", "finance", ["oauth2"]),
          ],
          totalCount: 7,
        };
      },
      async getService(service: string) {
        if (service === "needs_setup") return { ...policyDetail("user_required", false, service), description: "Detail description" };
        if (service === "ads") return policyDetail("default_only", true, service);
        return policyDetail("user_required", false, service);
      },
    });
    // Keep ledger visible for this team's existing connection even though new connections require operator configuration.
    await db.insert(tables.connection).values({
        organizationId: orgA, remoteUserId: orgA,
        provider: "ledger",
        accountLabel: "Ledger",
        status: "active",
        connectedAccountId: "acct_ledger",
        providerConfigId: "pc_ledger",
        remoteProjectId: "proj_ledger",
        connectedByUserId: admin,
      });
    try {
      const page = await listConnectorCatalog(actor());
      assert.ok(!("ok" in page));
      if ("ok" in page) return;
      assert.deepEqual(
        page.services.map((item) => item.service),
        ["ads", "devtool", "ledger", "needs_setup", "shop"],
      );
      assert.deepEqual(
        page.categories.map((item) => [item.id, item.count]),
        [
          ["cross_border_ecommerce", 1],
          ["marketing", 2],
          ["finance", 1],
          ["data", 1],
          ["developer_tools", 1],
        ],
      );
      const shop = page.services.find((item) => item.service === "shop");
      assert.deepEqual(shop?.categoryIds, ["data", "cross_border_ecommerce"]);
      assert.equal(shop?.description, "Shop summary");
      assert.equal(page.services.find((item) => item.service === "needs_setup")?.description, null);
      assert.deepEqual(page.services.filter((item) => item.categoryIds.includes("marketing")).map((item) => item.service), ["ads", "needs_setup"]);
    } finally {
      await resetOrg(orgA);
    }
  });

  it("returns an empty catalog with the caller's permissions when OOMOL is unconfigured", async () => {
    setOomolTeamClientForTests(null);
    assert.deepEqual(await listConnectorCatalog(actor()), {
      runtime: "unconfigured",
      canManage: true,
      categories: [],
      services: [],
    });
  });

  it("shares one catalog fetch and connectability scan between concurrent cold-cache requests", async () => {
    setOomolProjectClientForTests(null);
    let listLoads = 0;
    const loads = new Map<string, number>();
    const apiKeyServices = Array.from({ length: 13 }, (_, index) => ({
      ...summary(`key_${index}`, `Key Service ${index}`),
      authTypes: ["api_key"],
    }));
    setOomolTeamClientForTests({
      async listServices() {
        listLoads++;
        await new Promise((resolve) => setTimeout(resolve, 20));
        const services = [summary("ads", "Ads"), summary("crm", "CRM"), ...apiKeyServices];
        return { services, totalCount: services.length };
      },
      async getService(service: string) {
        loads.set(service, (loads.get(service) ?? 0) + 1);
        await new Promise((resolve) => setTimeout(resolve, 20));
        return policyDetail("default_only", true, service);
      },
    });
    const pages = await Promise.all([1, 2, 3].map(() => listConnectorCatalog(actor())));
    for (const page of pages) {
      assert.ok(!("ok" in page));
      if ("ok" in page) return;
      assert.equal(page.services.length, 15);
    }
    assert.equal(listLoads, 1);
    assert.deepEqual([...loads.entries()], [["ads", 1], ["crm", 1]]);
  });

  it("evicts the least recently used detail after 200 and drops expired entries", async () => {
    const loads = new Map<string, number>();
    setOomolTeamClientForTests({
      async listServices() {
        return { services: [], totalCount: 0 };
      },
      async getService(service: string) {
        loads.set(service, (loads.get(service) ?? 0) + 1);
        return policyDetail("default_only", true, service);
      },
    });
    setCatalogCacheNowForTests(() => 1_000);
    try {
      for (let index = 0; index < CATALOG_DETAIL_CACHE_LIMIT; index += 1) {
        const loaded = await loadCatalogDetailForTests(`svc_${index}`);
        assert.equal("service" in loaded, true);
      }
      const touched = await loadCatalogDetailForTests("svc_0");
      assert.equal("service" in touched, true);
      assert.equal(loads.get("svc_0"), 1);
      const overflow = await loadCatalogDetailForTests("svc_overflow");
      assert.equal("service" in overflow, true);
      const evicted = await loadCatalogDetailForTests("svc_1");
      assert.equal("service" in evicted, true);
      assert.equal(loads.get("svc_1"), 2);
      assert.equal(loads.get("svc_0"), 1);
      setCatalogCacheNowForTests(() => 1_000 + CATALOG_DETAIL_CACHE_TTL_MS);
      const expired = await loadCatalogDetailForTests("svc_0");
      assert.equal("service" in expired, true);
      assert.equal(loads.get("svc_0"), 2);
    } finally {
      setOomolTeamClientForTests(undefined);
      resetCatalogCacheForTests();
    }
  });

  it("hides third-party chat-app connectors from catalog, sign-in list and new connections, while keeping legacy accounts disconnectable", async () => {
    await resetOrg(orgA);
    resetCatalogCacheForTests();
    const hiddenIds = ["slack", "slackbot", "telegram", "imessage", "microsoft_teams", "microsoft_teams_bot", "whatsapp", "chat_api_for_whatsapp"];
    const details = new Map<string, ServiceDetail>([
      ["gmail", policyDetail("default_only", true, "gmail")],
      ...hiddenIds.map((service): [string, ServiceDetail] => [
        service,
        {
          ...policyDetail("default_only", true, service),
          authTypes: service === "telegram" || service === "whatsapp" || service === "chat_api_for_whatsapp" ? ["api_key"] : ["oauth2"],
          apiKeyConfig: service === "telegram" || service === "whatsapp" || service === "chat_api_for_whatsapp"
            ? { label: "API Key", fields: [] }
            : null,
        },
      ]),
    ]);
    setOomolTeamClientForTests({
      async listServices() {
        return { services: [...details.values()], totalCount: details.size };
      },
      async getService(service: string) {
        const hit = details.get(service);
        if (!hit) throw new OomolConnectorError(404, "not_found", "Not found");
        return hit;
      },
    });
    const project = new CatalogTeamFixture();
    await project.start();
    setOomolProjectClientForTests(project.projectClient());
    try {
      const catalog = await listConnectorCatalog(actor());
      assert.ok(!("ok" in catalog));
      if ("ok" in catalog) return;
      assert.deepEqual(catalog.services.map((s) => s.service), ["gmail"]);

      const signIn = await listSignInServices(orgA, actor());
      assert.deepEqual(signIn?.map((s) => s.service), ["gmail"]);

      for (const service of hiddenIds) {
        const accountsRes = await listServiceAccounts(actor(), service);
        assert.deepEqual(accountsRes, { ok: false, status: 404, error: "not_found" });
        const oauthRes = await startCatalogOAuth(actor(), service, { scope: "team", label: "Work" });
        assert.deepEqual(oauthRes, { ok: false, status: 404, error: "not_found" });
        const keyRes = await saveCatalogApiKey(actor(), service, { apiKey: "secret", scope: "team", label: "Work" });
        assert.deepEqual(keyRes, { ok: false, status: 404, error: "not_found" });
        const appRes = await saveOAuthApplication(actor(), service, { clientId: "id", clientSecret: "sec", scopes: [] });
        assert.deepEqual(appRes, { ok: false, status: 404, error: "not_found" });
        const chatRes = await chatConnectSummary({ orgId: orgA, userId: admin, memberId: "m1", service, scope: "team" });
        assert.equal(chatRes, null);
      }

      // Legacy connected account stays visible so an admin/owner can disconnect it, without allowing new connections or reconnects.
      for (const service of hiddenIds) {
        const legacyId = randomUUID();
        await db.insert(tables.connection).values({
          id: legacyId, organizationId: orgA, provider: service, accountLabel: "Old account", status: "active",
          connectedByUserId: admin, remoteUserId: "u-old", connectedAccountId: "acct-old",
          providerConfigId: "cfg-old", remoteProjectId: project.projectClient().projectId,
        });
        const legacyCatalog = await listConnectorCatalog(actor());
        assert.ok(!("ok" in legacyCatalog));
        if ("ok" in legacyCatalog) return;
        assert.deepEqual(legacyCatalog.services.map((s) => s.service), ["gmail", service]);

        const legacyPage = await listServiceAccounts(actor(), service);
        assert.ok(!("ok" in legacyPage));
        if ("ok" in legacyPage) return;
        assert.deepEqual(legacyPage.service.modes, ["unavailable"]);
        assert.equal(legacyPage.service.oauthSetup?.configurable, false);
        assert.equal(legacyPage.oauthSettings, null);
        assert.equal(legacyPage.accounts.length, 1);

        const disconnected = await disconnectServiceAccount(actor(), service, legacyId);
        assert.deepEqual(disconnected, { ok: true });
        assert.deepEqual(await listServiceAccounts(actor(), service), { ok: false, status: 404, error: "not_found" });
        const afterDisconnect = await listConnectorCatalog(actor());
        assert.ok(!("ok" in afterDisconnect));
        if ("ok" in afterDisconnect) return;
        assert.deepEqual(afterDisconnect.services.map((s) => s.service), ["gmail"]);
      }
    } finally {
      setOomolTeamClientForTests(undefined);
      setOomolProjectClientForTests(undefined);
      await project.close();
      resetCatalogCacheForTests();
      await resetOrg(orgA);
    }
  });

  it("blocks in-flight new hidden-service authorizations across web polling and chat callbacks while letting in-flight reconnects finish", async () => {
    await resetOrg(orgA);
    resetCatalogCacheForTests();
    const details = new Map<string, ServiceDetail>([
      ["gmail", policyDetail("default_only", true, "gmail")],
      ["slack", { ...policyDetail("default_only", true, "slack"), displayName: "Slack" }],
    ]);
    setOomolTeamClientForTests({
      async listServices() {
        return { services: [...details.values()], totalCount: details.size };
      },
      async getService(service: string) {
        const hit = details.get(service);
        if (!hit) throw new OomolConnectorError(404, "not_found", "Not found");
        return hit;
      },
    });
    const fixture = new CatalogTeamFixture();
    await fixture.start();
    const client = fixture.projectClient();
    setOomolProjectClientForTests(client);
    try {
      const cfg = await client.createCustomOAuthConfig({
        service: "slack",
        slug: "legacy-slack-oauth",
        client: { clientId: "cid", clientSecret: "csec", redirectUri: "http://localhost:3000/api/connector-oauth/callback", scopes: [] },
      });

      // Keep an existing active named Slack account to ensure blocked pre-rollout attempts never touch it.
      const existingId = randomUUID();
      await db.insert(tables.connection).values({
        id: existingId, organizationId: orgA, provider: "slack", accountLabel: "Existing Slack", status: "active",
        connectedByUserId: admin, remoteUserId: orgA, connectedAccountId: "acct-existing",
        providerConfigId: cfg.id, remoteProjectId: client.projectId,
      });

      // 1) Web polling path:
      // 1a) Pre-rollout new unnamed attempt that finished OAuth at provider -> must NOT activate, must revoke remote account & delete row.
      const webNewReq = await client.link({ providerConfigId: cfg.id, userId: orgA, returnUri: "http://localhost:3000/connector/callback" });
      fixture.markConnected(webNewReq.id, "acct-blocked-web");
      const webNewId = randomUUID();
      await db.insert(tables.connection).values({
        id: webNewId, organizationId: orgA, provider: "slack", accountLabel: null, status: "pending",
        connectedByUserId: admin, remoteUserId: orgA, startAttemptId: randomUUID(),
        connectionRequestId: webNewReq.id, providerConfigId: cfg.id, remoteProjectId: client.projectId,
      });

      // 1b) Pre-rollout new unnamed attempt still initiated at provider: opening Integrations BEFORE consent must
      // keep it invisible and pending (not deleted early), so a later third-party consent is still caught and revoked.
      const webLateReq = await client.link({ providerConfigId: cfg.id, userId: orgA, returnUri: "http://localhost:3000/connector/callback" });
      const webLateId = randomUUID();
      await db.insert(tables.connection).values({
        id: webLateId, organizationId: orgA, provider: "slack", accountLabel: null, status: "pending",
        connectedByUserId: admin, remoteUserId: orgA, startAttemptId: randomUUID(),
        connectionRequestId: webLateReq.id, providerConfigId: cfg.id, remoteProjectId: client.projectId,
      });

      // 1c) Pre-rollout chat attempt also still initiated when Integrations opens first, then consented later and finished via chat callback.
      const chatLateReq = await client.link({ providerConfigId: cfg.id, userId: orgA, returnUri: "http://localhost:3000/connect/callback" });
      const chatLateId = randomUUID();
      const chatLateAttempt = randomUUID();
      await db.insert(tables.connection).values({
        id: chatLateId, organizationId: orgA, provider: "slack", accountLabel: null, status: "pending",
        connectedByUserId: admin, remoteUserId: orgA, startAttemptId: chatLateAttempt,
        connectionRequestId: chatLateReq.id, providerConfigId: cfg.id, remoteProjectId: client.projectId,
      });

      // 1d) Abandoned unnamed hidden attempt past ATTEMPT_TTL_MS -> cleaned up immediately on poll.
      const staleReq = await client.link({ providerConfigId: cfg.id, userId: orgA, returnUri: "http://localhost:3000/connector/callback" });
      const staleId = randomUUID();
      await db.insert(tables.connection).values({
        id: staleId, organizationId: orgA, provider: "slack", accountLabel: null, status: "pending",
        connectedByUserId: admin, remoteUserId: orgA, startAttemptId: randomUUID(),
        connectionRequestId: staleReq.id, providerConfigId: cfg.id, remoteProjectId: client.projectId,
        updatedAt: new Date(Date.now() - ATTEMPT_TTL_MS - 60_000),
      });

      // 1e) Pre-rollout in-flight reconnect of an existing named account -> must still complete cleanly.
      const webReconnectReq = await client.link({ providerConfigId: cfg.id, userId: orgA, returnUri: "http://localhost:3000/connector/callback" });
      fixture.markConnected(webReconnectReq.id, "acct-reconnected-web");
      const webReconnectId = randomUUID();
      await db.insert(tables.connection).values({
        id: webReconnectId, organizationId: orgA, provider: "slack", accountLabel: "Reconnecting Slack", status: "pending",
        connectedByUserId: admin, remoteUserId: orgA, startAttemptId: randomUUID(),
        connectionRequestId: webReconnectReq.id, providerConfigId: cfg.id, remoteProjectId: client.projectId,
      });

      const webPage = await listServiceAccounts(actor(), "slack");
      assert.ok(!("ok" in webPage));
      if ("ok" in webPage) return;
      assert.deepEqual(webPage.accounts.map((a) => [a.label, a.status]).sort(), [
        ["Existing Slack", "active"],
        ["Reconnecting Slack", "active"],
      ]);
      assert.equal(await db.query.connection.findFirst({ where: { id: webNewId } }), undefined);
      assert.equal(await db.query.connection.findFirst({ where: { id: staleId } }), undefined);
      // Still-initiated attempts stay hidden in the UI yet pending in DB so delayed consent can still be revoked.
      assert.equal((await db.query.connection.findFirst({ where: { id: webLateId } }))?.status, "pending");
      assert.equal((await db.query.connection.findFirst({ where: { id: chatLateId } }))?.status, "pending");
      assert.ok(fixture.deletedAppIds.includes("acct-blocked-web"));
      assert.equal(fixture.hasApp("acct-blocked-web"), false);
      assert.equal(fixture.hasApp("acct-reconnected-web"), true);

      // Delayed consent after opening Integrations: user later clicks Allow on the third-party page.
      // Web poll catches and revokes the late web grant; chat callback catches and revokes the late chat grant.
      fixture.markConnected(webLateReq.id, "acct-late-web");
      fixture.markConnected(chatLateReq.id, "acct-late-chat");

      const chatLateOutcome = await finishChatAttempt({
        organizationId: orgA,
        connectionId: chatLateId,
        attemptId: chatLateAttempt,
        requestId: chatLateReq.id,
        label: "Late Chat Slack",
      });
      assert.deepEqual(chatLateOutcome, { state: "failed" });
      assert.equal(await db.query.connection.findFirst({ where: { id: chatLateId } }), undefined);
      assert.ok(fixture.deletedAppIds.includes("acct-late-chat"));
      assert.equal(fixture.hasApp("acct-late-chat"), false);

      const webPageAfterLate = await listServiceAccounts(actor(), "slack");
      assert.ok(!("ok" in webPageAfterLate));
      if ("ok" in webPageAfterLate) return;
      assert.deepEqual(webPageAfterLate.accounts.map((a) => [a.label, a.status]).sort(), [
        ["Existing Slack", "active"],
        ["Reconnecting Slack", "active"],
      ]);
      assert.equal(await db.query.connection.findFirst({ where: { id: webLateId } }), undefined);
      assert.ok(fixture.deletedAppIds.includes("acct-late-web"));
      assert.equal(fixture.hasApp("acct-late-web"), false);

      const existingAfterWeb = await db.query.connection.findFirst({ where: { id: existingId } }).then(requireRow);
      assert.equal(existingAfterWeb.status, "active");
      assert.equal(existingAfterWeb.connectedAccountId, "acct-existing");
      const reconnectedAfterWeb = await db.query.connection.findFirst({ where: { id: webReconnectId } }).then(requireRow);
      assert.equal(reconnectedAfterWeb.status, "active");
      assert.equal(reconnectedAfterWeb.connectedAccountId, "acct-reconnected-web");

      // 2) Chat callback path (finishChatAttempt):
      // 2a) Pre-rollout new unnamed attempt that finished OAuth at provider -> fails, revokes remote account, deletes row, leaves existing active account untouched.
      const chatNewReq = await client.link({ providerConfigId: cfg.id, userId: orgA, returnUri: "http://localhost:3000/connect/callback" });
      fixture.markConnected(chatNewReq.id, "acct-blocked-chat");
      const chatNewId = randomUUID();
      const chatNewAttempt = randomUUID();
      await db.insert(tables.connection).values({
        id: chatNewId, organizationId: orgA, provider: "slack", accountLabel: null, status: "pending",
        connectedByUserId: admin, remoteUserId: orgA, startAttemptId: chatNewAttempt,
        connectionRequestId: chatNewReq.id, providerConfigId: cfg.id, remoteProjectId: client.projectId,
      });

      const chatNewOutcome = await finishChatAttempt({
        organizationId: orgA,
        connectionId: chatNewId,
        attemptId: chatNewAttempt,
        requestId: chatNewReq.id,
        label: "Should Not Activate",
      });
      assert.deepEqual(chatNewOutcome, { state: "failed" });
      assert.equal(await db.query.connection.findFirst({ where: { id: chatNewId } }), undefined);
      assert.ok(fixture.deletedAppIds.includes("acct-blocked-chat"));
      assert.equal(fixture.hasApp("acct-blocked-chat"), false);
      const existingAfterChat = await db.query.connection.findFirst({ where: { id: existingId } }).then(requireRow);
      assert.equal(existingAfterChat.status, "active");
      assert.equal(existingAfterChat.connectedAccountId, "acct-existing");

      // 2b) Pre-rollout in-flight reconnect of an existing named account -> completes cleanly via chat callback.
      const chatReconnectReq = await client.link({ providerConfigId: cfg.id, userId: orgA, returnUri: "http://localhost:3000/connect/callback" });
      fixture.markConnected(chatReconnectReq.id, "acct-reconnected-chat");
      const chatReconnectId = randomUUID();
      const chatReconnectAttempt = randomUUID();
      await db.insert(tables.connection).values({
        id: chatReconnectId, organizationId: orgA, provider: "slack", accountLabel: "Reconnecting Chat Slack", status: "pending",
        connectedByUserId: admin, remoteUserId: orgA, startAttemptId: chatReconnectAttempt,
        connectionRequestId: chatReconnectReq.id, providerConfigId: cfg.id, remoteProjectId: client.projectId,
      });

      const chatReconnectOutcome = await finishChatAttempt({
        organizationId: orgA,
        connectionId: chatReconnectId,
        attemptId: chatReconnectAttempt,
        requestId: chatReconnectReq.id,
      });
      assert.deepEqual(chatReconnectOutcome, { state: "connected", label: "Reconnecting Chat Slack", serviceName: "Slack" });
      assert.equal(fixture.hasApp("acct-reconnected-chat"), true);
      const reconnectedAfterChat = await db.query.connection.findFirst({ where: { id: chatReconnectId } }).then(requireRow);
      assert.equal(reconnectedAfterChat.status, "active");
      assert.equal(reconnectedAfterChat.connectedAccountId, "acct-reconnected-chat");
    } finally {
      setOomolTeamClientForTests(undefined);
      setOomolProjectClientForTests(undefined);
      await fixture.close();
      resetCatalogCacheForTests();
      await resetOrg(orgA);
    }
  });
});

function actor() {
  return { organizationId: orgA, userId: admin, role: "admin" as const };
}

async function bindFixture(fixture: CatalogTeamFixture) {
  setOomolTeamClientForTests(await fixture.start());
  setOomolProjectClientForTests(fixture.projectClient());
}

function saasInitiated(
  input: { providerConfigId: string; userId: string; returnUri: string },
  id = "req_stub",
) {
  return {
    id,
    status: "initiated" as const,
    authorizationUrl: "https://connector.oomol.com/oauth/github",
    projectId: "proj_fixture",
    providerConfigId: input.providerConfigId,
    externalUserId: input.userId,
    connectedAccountId: null,
    accountLabel: null,
  };
}

function saasAccount(
  input: { providerConfigId: string; userId: string },
  id = "app_stub",
  accountLabel: string | null = null,
) {
  return {
    id,
    projectId: "proj_fixture",
    providerConfigId: input.providerConfigId,
    externalUserId: input.userId,
    accountLabel,
  };
}

function scriptedProject(handlers: {
  link?: (input: { providerConfigId: string; userId: string; returnUri: string }) => ReturnType<typeof saasInitiated>;
  connectApiKey?: (input: {
    providerConfigId: string;
    userId: string;
    apiKey: string;
    extra?: Record<string, string>;
  }) => ReturnType<typeof saasAccount>;
}) {
  return {
    projectId: "proj_fixture",
    async listProviderConfigs() { return []; },
    async createCustomOAuthConfig() { throw new Error("unused"); },
    async deleteProviderConfig() { throw new Error("unused"); },
    async ensureProviderConfig(input: { service: string; authType: string }) {
      return { id: `pc_${input.service}_${input.authType}` };
    },
    async link(input: { providerConfigId: string; userId: string; returnUri: string }) {
      return handlers.link?.(input) ?? saasInitiated(input);
    },
    async getConnectionRequest() {
      throw new Error("unused");
    },
    async connectApiKey(input: {
      providerConfigId: string;
      userId: string;
      apiKey: string;
      extra?: Record<string, string>;
    }) {
      return handlers.connectApiKey?.(input) ?? saasAccount(input);
    },
    async connectCustomCredential() {
      throw new Error("unused");
    },
    async disconnect() {
      throw new Error("unused");
    },
  };
}

function policyDetail(policy: "default_only" | "user_required", configured: boolean, service = "document_service"): ServiceDetail {
  return {
    service,
    displayName: service,
    searchAliases: [],
    iconUrl: null,
    homepageUrl: null,
    categories: [{ id: "general", displayName: "General" }],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig: {
      service,
      clientConfigPolicy: policy,
      configured,
      nextConnectSource: configured ? (policy === "default_only" ? "default" : "user") : "unconfigured",
    },
  };
}

const DEPLOYMENT_APP = { clientId: "bling-deployment-client", clientSecret: "bling-deployment-fixture" };

function setDeploymentApps(apps: Record<string, unknown> | null) {
  if (apps) process.env.WAKA_CONNECTOR_OAUTH_APPS = JSON.stringify(apps);
  else delete process.env.WAKA_CONNECTOR_OAUTH_APPS;
}

/** A service with no hosted client, so a team needs an app before it can connect. */
function blingDetail(): ServiceDetail {
  return { ...policyDetail("user_required", false, "bling"), displayName: "Bling" };
}

function bindService(detail: ServiceDetail) {
  setOomolTeamClientForTests({
    async listServices() { return { services: [detail], totalCount: 1 }; },
    async getService() { return detail; },
  });
}

function cloudflareDetail(): ServiceDetail {
  return {
    ...policyDetail("default_only", true, "cloudflare_browser_rendering"),
    displayName: "Cloudflare Browser Rendering",
    authTypes: ["oauth2", "api_key"],
  };
}

function summary(service: string, displayName: string) {
  return {
    service,
    displayName,
    searchAliases: service === "document_service" ? ["documents"] : [],
    iconUrl: null,
    homepageUrl: null,
    categories: [{ id: "general", displayName: "General" }],
    authTypes: ["oauth2"],
  };
}

function githubDetail(): ServiceDetail {
  const oauthClientConfig = {
    service: "github",
    clientConfigPolicy: "default_only",
    configured: true,
    nextConnectSource: "default",
    authorizationOptions: [
      {
        id: "read:user",
        label: "Basic account information",
        description: "Read the connected GitHub account profile.",
        required: true,
        defaultSelected: true,
        risk: "standard",
      },
      {
        id: "repo",
        label: "Repository access",
        description: "Read and modify repositories.",
        required: false,
        defaultSelected: true,
        risk: "sensitive",
      },
    ],
  };
  return {
    service: "github",
    displayName: "GitHub",
    searchAliases: [],
    iconUrl: null,
    homepageUrl: "https://github.com",
    categories: [{ id: "developer", displayName: "Developer" }],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig,
  };
}

function shopeeDetail(): ServiceDetail {
  const oauthClientConfig = {
    service: "shopee",
    clientConfigPolicy: "default_only",
    configured: true,
    nextConnectSource: "default",
    clientConfigFields: [
      {
        key: "partnerKey",
        label: "Partner Key",
        description: "Shopee partner key",
        location: "secretExtra",
        inputType: "password",
        required: true,
        defaultValue: "do-not-echo",
      },
      {
        key: "environment",
        label: "Environment",
        description: "sandbox or production",
        location: "extra",
        inputType: "text",
        required: true,
        defaultValue: "production",
      },
    ],
  };
  return {
    service: "shopee",
    displayName: "Shopee",
    searchAliases: [],
    iconUrl: null,
    homepageUrl: "https://open.shopee.com",
    categories: [{ id: "commerce", displayName: "Commerce" }],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig,
  };
}

function documentDetail(): ServiceDetail {
  const oauthClientConfig = {
    service: "document_service",
    clientConfigPolicy: "user_required",
    configured: false,
    nextConnectSource: "unconfigured",
    clientConfigFields: [
      {
        key: "appId",
        label: "App ID",
        description: "Document Service app id",
        location: "extra",
        inputType: "text",
        required: true,
      },
    ],
  };
  return {
    service: "document_service",
    displayName: "Document Service",
    searchAliases: ["documents"],
    iconUrl: null,
    homepageUrl: "https://example.test",
    categories: [{ id: "communication", displayName: "Communication" }],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig,
  };
}

async function resetOrg(organizationId: string) {
  await db.delete(tables.connection).where(eq(tables.connection.organizationId, organizationId));
}

async function cleanupOrg(organizationId: string) {
  await resetOrg(organizationId);
  await db.delete(tables.member).where(eq(tables.member.organizationId, organizationId));
  await db.delete(tables.organization).where(eq(tables.organization.id, organizationId));
}
