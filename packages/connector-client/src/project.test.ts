import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { OomolConnectorError } from "./http";
import { OomolProjectClient, oomolProjectConfigFromEnv, providerConfigSlug } from "./project";

const PROJECT_ID = "proj_test";
const TEAM_KEY = "team-key-c6-do-not-leak";
const PROJECT_KEY = "project-key-c6-do-not-leak";

describe("oomol project config", () => {
  it("reads the project key and project id, and ignores a blank value", () => {
    const config = oomolProjectConfigFromEnv({
      OOMOL_PROJECT_API_KEY: `  ${PROJECT_KEY}  `,
      OOMOL_PROJECT_ID: `  ${PROJECT_ID}  `,
      OOMOL_PERSONAL_API_KEY: `  ${TEAM_KEY}  `,
      OOMOL_ORGANIZATION_NAME: "  operator-team  ",
    });
    assert.equal(config?.projectApiKey, PROJECT_KEY);
    assert.equal(config?.projectId, PROJECT_ID);
    assert.equal(config?.teamApiKey, TEAM_KEY);
    assert.equal(config?.organizationName, "operator-team");
    assert.equal(oomolProjectConfigFromEnv({ OOMOL_PROJECT_API_KEY: PROJECT_KEY, OOMOL_PROJECT_ID: PROJECT_ID, OOMOL_PERSONAL_API_KEY: TEAM_KEY, OOMOL_ORGANIZATION_NAME: "  " })?.organizationName, undefined);
    assert.equal(oomolProjectConfigFromEnv({ OOMOL_PERSONAL_API_KEY: TEAM_KEY }), null);
    assert.equal(oomolProjectConfigFromEnv({ OOMOL_CONNECTOR_API_KEY: PROJECT_KEY, OOMOL_PROJECT_ID: PROJECT_ID, OOMOL_PERSONAL_API_KEY: TEAM_KEY }), null);
  });
});

describe("OomolProjectClient.executeProxy", () => {
  const account = { service: "google drive/x", userId: "wm_owner", providerConfigId: "pc_1", connectedAccountId: "ca_1" };
  const call = (client: OomolProjectClient, maxBytes?: number) => client.executeProxy(
    { ...account, request: { endpoint: "/drive/v3/changes", method: "GET", query: { pageToken: "7" } } }, { maxBytes },
  );
  const rejects = (status: number, code: string) => (error: unknown) =>
    error instanceof OomolConnectorError && error.status === status && error.errorCode === code
    && !error.message.includes(PROJECT_KEY) && !error.message.includes(TEAM_KEY);

  it("sends the account and the provider request, and returns the provider response", async () => {
    const client = newClient(async (input, init) => {
      assert.equal(new URL(String(input)).pathname, "/v1/saas/proxy/google%20drive%2Fx");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${PROJECT_KEY}`);
      assert.deepEqual(JSON.parse(String(init?.body)), {
        providerConfigId: "pc_1", userId: "wm_owner", connectedAccountId: "ca_1",
        request: { endpoint: "/drive/v3/changes", method: "GET", query: { pageToken: "7" } },
      });
      return json(200, { success: true, data: { status: 200, headers: { etag: "a", bad: 1 }, data: { changes: [] } }, meta: { executionId: "e" } });
    });
    assert.deepEqual(await call(client), { status: 200, headers: { etag: "a" }, data: { changes: [] } });
  });

  it("forwards query, headers and a JSON body", async () => {
    const request = {
      endpoint: "/graphql", method: "POST" as const, query: { limit: 20, active: true },
      headers: { accept: "application/json" }, body: { query: "query { viewer { id } }", variables: { first: 1 } },
    };
    const client = newClient(async (_input, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)).request, request);
      return json(200, { success: true, data: { status: 200, headers: {}, data: null } });
    });
    assert.equal((await client.executeProxy({ ...account, request })).data, null);
  });

  it("maps connector and provider failures without exposing keys", async () => {
    for (const [status, code] of [[409, "credential_expired"], [404, "connected_account_not_found"], [429, "rate_limited"], [502, "proxy_upstream_error"]] as const) {
      const client = newClient(async () => json(status, { success: false, errorCode: code, errorMessage: `failed with ${PROJECT_KEY} and ${TEAM_KEY}` }));
      await assert.rejects(call(client), rejects(status, code));
    }
    const offline = newClient(async () => { throw new Error(`socket closed for ${PROJECT_KEY}`); });
    await assert.rejects(call(offline), rejects(502, "network"));
  });

  it("rejects a malformed or oversized response", async () => {
    for (const data of [undefined, {}, { status: "200", data: 1 }, { status: 200, headers: {} }]) {
      await assert.rejects(call(newClient(async () => json(200, { success: true, data }))), rejects(502, "invalid_response"));
    }
    const large = newClient(async () => json(200, { success: true, data: { status: 200, headers: {}, data: "x".repeat(2_000) } }));
    await assert.rejects(call(large, 500), OomolConnectorError);
  });
});

describe("OomolProjectClient", () => {
  it("creates an explicit custom application and returns no client credentials", async () => {
    const client = newClient(async (_input, init) => {
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${TEAM_KEY}`);
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body, {
        service: "attio", slug: "waka-app-unique", displayName: "Waka attio", authType: "oauth2",
        oauth: { clientConfigSource: "custom", clientId: "client-a", clientSecret: "secret-a", redirectUri: "https://waka.example/api/connector-oauth/callback", scopes: ["record_permission:read"] },
      });
      return json(200, { success: true, data: { ...body, id: "pc_custom" } });
    });
    assert.deepEqual(await client.createCustomOAuthConfig({
      service: "attio", slug: "waka-app-unique",
      client: { clientId: "client-a", clientSecret: "secret-a", redirectUri: "https://waka.example/api/connector-oauth/callback", scopes: ["record_permission:read"], extra: {}, secretExtra: {} },
    }), { id: "pc_custom" });
  });

  it("sends application fields under oauth and discards credentials echoed in the response", async () => {
    const fields = { extra: { environment: "sandbox", regions: ["us", "ca"] }, secretExtra: { partnerKey: "fixture-partner" } };
    const client = newClient(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body.oauth.extra, fields.extra);
      assert.deepEqual(body.oauth.secretExtra, fields.secretExtra);
      return json(200, { success: true, data: { ...body, id: "pc_custom" } });
    });
    assert.deepEqual(await client.createCustomOAuthConfig({
      service: "shopee", slug: "waka-app-unique",
      client: { clientId: "client-a", clientSecret: "secret-a", redirectUri: "https://waka.example/callback", ...fields },
    }), { id: "pc_custom" });
  });

  it("deletes a provider config with the team key and treats an absent one as removed", async () => {
    const calls: { method: string | undefined; path: string; auth: string | null; org: string | null }[] = [];
    let status = 200;
    const client = new OomolProjectClient({
      baseUrl: "https://connector.test",
      projectApiKey: PROJECT_KEY,
      projectId: PROJECT_ID,
      teamApiKey: TEAM_KEY,
      organizationName: "operator-team",
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        calls.push({ method: init?.method, path: new URL(String(input)).pathname, auth: headers.get("authorization"), org: headers.get("x-oo-organization-name") });
        return status === 200 ? json(200, { success: true, data: { deleted: true } }) : json(status, { success: false, errorCode: status === 404 ? "not_found" : "request_failed" });
      },
    });
    await client.deleteProviderConfig("pc/custom");
    assert.deepEqual(calls, [{ method: "DELETE", path: `/v1/saas/projects/${PROJECT_ID}/provider-configs/pc%2Fcustom`, auth: `Bearer ${TEAM_KEY}`, org: "operator-team" }]);
    status = 404;
    await client.deleteProviderConfig("pc_gone");
    status = 503;
    await assert.rejects(() => client.deleteProviderConfig("pc_custom"), (error: unknown) => error instanceof OomolConnectorError && error.status === 503);
  });

  it("redacts custom OAuth credentials from upstream and transport errors", async () => {
    const credentials = { clientSecret: "fixture-client", secretExtra: { partnerKey: "fixture-partner", token: "fixture-token" }, extra: { password: "fixture-password" } };
    for (const secret of [credentials.clientSecret, ...Object.values(credentials.secretExtra), credentials.extra.password]) {
      let transportFailure = false;
      const client = newClient(async () => {
        if (transportFailure) throw new Error(`bad client-secret=${secret}`);
        return json(400, { success: false, errorCode: secret, errorMessage: `bad client-secret=${secret}` });
      });
      const redacted = (error: unknown) => {
        assert.ok(error instanceof OomolConnectorError);
        assert.equal(String(error).includes(secret), false);
        assert.equal(error.errorCode.includes(secret), false);
        return true;
      };
      await assert.rejects(() => client.createCustomOAuthConfig({
        service: "attio", slug: "waka-app-unique", client: { clientId: "client-a", redirectUri: "https://waka.example/api/connector-oauth/callback", ...credentials },
      }), redacted);
      transportFailure = true;
      await assert.rejects(() => client.listProviderConfigs(), redacted);
    }
  });

  it("never selects another organization's config by service and auth type", async () => {
    const calls: string[] = [];
    const client = newClient(async (_input, init) => {
      calls.push(init?.method ?? "GET");
      if (init?.method === "GET") return json(200, { success: true, data: [
        { id: "pc_private", service: "attio", authType: "oauth2", slug: "org-other-attio" },
        { id: "pc_wrong_service", service: "github", authType: "oauth2", slug: providerConfigSlug("attio", "oauth2") },
      ] });
      const body = JSON.parse(String(init?.body));
      assert.equal(body.slug, providerConfigSlug("attio", "oauth2"));
      assert.deepEqual(body.oauth, { clientConfigSource: "system" });
      return json(200, { success: true, data: { id: "pc_system", service: "attio", authType: "oauth2" } });
    });
    assert.deepEqual(await client.ensureProviderConfig({ service: "attio", authType: "oauth2" }), { id: "pc_system" });
    assert.deepEqual(calls, ["GET", "POST"]);
  });

  it("manages configs in the operator team and links with the project key", async () => {
    const methods: string[] = [];
    const client = new OomolProjectClient({
      baseUrl: "https://connector.test",
      projectApiKey: PROJECT_KEY,
      projectId: PROJECT_ID,
      teamApiKey: TEAM_KEY,
      organizationName: "operator-team",
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (new URL(String(input)).pathname.endsWith("/provider-configs")) {
          if (headers.get("x-oo-organization-name") !== "operator-team") {
            return json(404, { errorCode: "project_not_found" });
          }
          assert.equal(headers.get("authorization"), `Bearer ${TEAM_KEY}`);
          methods.push(init?.method ?? "GET");
          return json(200, { success: true, data: init?.method === "GET" ? [] : {
            id: "pc_posthog", service: "posthog", authType: "oauth2",
          } });
        }
        assert.equal(headers.get("authorization"), `Bearer ${PROJECT_KEY}`);
        assert.equal(headers.has("x-oo-organization-name"), false);
        const body = JSON.parse(String(init?.body));
        assert.equal(body.userId, "waka-customer-org");
        return json(200, { success: true, data: {
          id: "req_posthog", status: "initiated", projectId: PROJECT_ID,
          providerConfigId: body.providerConfigId, externalUserId: body.userId,
          authorizationUrl: "https://connector.test/oauth/posthog", connectedAccountId: null,
        } });
      },
    });
    const config = await client.ensureProviderConfig({ service: "posthog", authType: "oauth2" });
    const linked = await client.link({ providerConfigId: config.id, userId: "waka-customer-org", returnUri: "https://waka.test/connector/callback" });
    assert.equal(linked.id, "req_posthog");
    assert.deepEqual(methods, ["GET", "POST"]);
  });

  it("reuses one provider config when two ensures race", async () => {
    const configs: Array<Record<string, unknown>> = [];
    let lists = 0;
    let creates = 0;
    let releaseLists: () => void = () => undefined;
    const bothListed = new Promise<void>((resolve) => {
      releaseLists = resolve;
    });
    const fetchImpl: typeof fetch = async (input, init) => {
      assert.equal(new Headers(init?.headers).has("x-oo-organization-name"), false);
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (method === "GET" && url.pathname.endsWith("/provider-configs")) {
        lists += 1;
        if (lists === 2) releaseLists();
        if (lists <= 2) await bothListed;
        return json(200, { success: true, message: "OK", data: configs.map((row) => ({ ...row })) });
      }
      if (method === "POST" && url.pathname.endsWith("/provider-configs")) {
        creates += 1;
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        assert.equal(body.service, "github");
        assert.equal(body.authType, "oauth2");
        assert.equal(body.slug, providerConfigSlug("github", "oauth2"));
        assert.deepEqual(body.oauth, { clientConfigSource: "system" });
        assert.equal("apiKey" in body, false);
        if (creates === 1) {
          const row = {
            id: "pc_github",
            service: "github",
            authType: "oauth2",
            slug: body.slug,
            displayName: body.displayName,
            oauthConfig: { clientConfigSource: "system" },
          };
          configs.push(row);
          return json(200, { success: true, message: "OK", data: row });
        }
        return json(409, { success: false, errorCode: "conflict", errorMessage: "slug exists" });
      }
      return json(404, { success: false, errorCode: "not_found", errorMessage: "missing" });
    };
    const client = newClient(fetchImpl);
    const [first, second] = await Promise.all([
      client.ensureProviderConfig({ service: "github", authType: "oauth2" }),
      client.ensureProviderConfig({ service: "github", authType: "oauth2" }),
    ]);
    assert.equal(first.id, "pc_github");
    assert.equal(second.id, "pc_github");
    assert.equal(configs.length, 1);
    assert.equal(creates, 2);
    const third = await client.ensureProviderConfig({ service: "github", authType: "oauth2" });
    assert.equal(third.id, "pc_github");
    assert.equal(creates, 2);
  });

  it("creates an api-key config without a credential and scrubs that credential from errors", async () => {
    const secret = "sk-c6-probe-secret-value";
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (method === "GET") return json(200, { success: true, data: [] });
      if (url.pathname.endsWith("/provider-configs")) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        assert.equal("apiKey" in body, false);
        return json(200, {
          success: true,
          data: { id: "pc_track", service: "17track", authType: "api_key", slug: body.slug },
        });
      }
      if (url.pathname.endsWith("/api-key")) {
        return json(502, { success: false, errorCode: secret, errorMessage: `leaked ${secret}` });
      }
      return json(404, { success: false, errorCode: "not_found", errorMessage: "missing" });
    };
    const client = newClient(fetchImpl);
    const config = await client.ensureProviderConfig({ service: "17track", authType: "api_key" });
    assert.equal(config.id, "pc_track");
    assert.equal((bodies[0] as { oauth?: unknown }).oauth, undefined);
    await assert.rejects(
      () => client.connectApiKey({ providerConfigId: "pc_track", userId: "org_a", apiKey: secret, extra: { signingSecret: secret } }),
      (error: unknown) => {
        assert.ok(error instanceof OomolConnectorError);
        assert.equal(error.errorCode, "connector_failed");
        assert.equal(error.message.includes(secret), false);
        assert.equal(String(error).includes(PROJECT_KEY), false);
        assert.equal(String(error).includes(TEAM_KEY), false);
        return true;
      },
    );
  });

  it("rejects a connected account that belongs to another user and never rewrites the user id", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      seen.push(body);
      if (body.userId !== "org_owner" || body.connectedAccountId !== "ca_owner") {
        return json(403, { success: false, errorCode: "identity_mismatch", errorMessage: "account belongs to another user" });
      }
      return json(200, { success: true, data: { output: { title: "ok" } } });
    };
    const client = newClient(fetchImpl);
    await assert.rejects(
      () =>
        client.execute({
          actionId: "document_service.get_document",
          userId: "org_other",
          providerConfigId: "pc_document_service",
          connectedAccountId: "ca_owner",
          input: { documentId: "dox" },
        }),
      (error: unknown) => error instanceof OomolConnectorError && error.errorCode === "identity_mismatch",
    );
    const ok = await client.execute({
      actionId: "document_service.get_document",
      userId: "org_owner",
      providerConfigId: "pc_document_service",
      connectedAccountId: "ca_owner",
      input: { documentId: "dox" },
    });
    assert.deepEqual(ok, { title: "ok" });
    assert.deepEqual(seen[0], {
      providerConfigId: "pc_document_service",
      userId: "org_other",
      connectedAccountId: "ca_owner",
      input: { documentId: "dox" },
    });
    assert.equal(seen.some((body) => body.userId === "org_owner" && body.connectedAccountId !== "ca_owner"), false);
  });

  it("rejects a link whose external user is not the organization", async () => {
    const fetchImpl: typeof fetch = async () =>
      json(200, {
        success: true,
        data: {
          id: "req_1",
          status: "initiated",
          projectId: PROJECT_ID,
          providerConfigId: "pc_github",
          externalUserId: "org_other",
          authorizationUrl: "https://connector.oomol.com/oauth/github",
          connectedAccountId: null,
        },
      });
    const client = newClient(fetchImpl);
    await assert.rejects(
      () => client.link({ providerConfigId: "pc_github", userId: "org_a", returnUri: "https://app.example/connector" }),
      (error: unknown) => error instanceof OomolConnectorError && error.errorCode === "identity_mismatch",
    );
  });
});

function newClient(fetchImpl: typeof fetch): OomolProjectClient {
  return new OomolProjectClient({
    baseUrl: "https://connector.test",
    projectApiKey: PROJECT_KEY,
    projectId: PROJECT_ID,
    teamApiKey: TEAM_KEY,
    fetchImpl,
  });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
