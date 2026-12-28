import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { randomUUID } from "node:crypto";
import { findOrganizationOAuthConfig, OomolProjectClient, oomolProjectConfigFromEnv, organizationOAuthConfigSlug } from "./project";

import { oomolTeamConfigFromEnv, OomolTeamClient } from "./team";

const enabled = process.env.WAKA_REAL_CONNECTOR === "1";

describe("real OOMOL localized permission metadata", { skip: process.env.WAKA_REAL_CONNECTOR_LOCALE === "1" ? false : "set WAKA_REAL_CONNECTOR_LOCALE=1" }, () => {
  it("returns Chinese and English descriptions with identical scope identities and selection rules", async () => {
    const team = client();
    for (const service of ["github", "slack"]) {
      const [en, zh] = await Promise.all([team.getService(service, { locale: "en" }), team.getService(service, { locale: "zh" })]);
      const english = en.oauthClientConfig?.authorizationOptions as Array<Record<string, unknown>>;
      const chinese = zh.oauthClientConfig?.authorizationOptions as Array<Record<string, unknown>>;
      assert.ok(english.length > 0);
      assert.equal(chinese.length, english.length);
      const rules = (options: Array<Record<string, unknown>>) => options.map(({ label: _label, description: _description, ...rule }) => rule);
      assert.deepEqual(rules(chinese), rules(english));
      assert.deepEqual(zh.oauthClientConfig?.oauthScopes, en.oauthClientConfig?.oauthScopes);
      assert.ok(chinese.some((option) => /[\u4e00-\u9fff]/.test(String(option.label))));
      assert.ok(chinese.some((option) => /[\u4e00-\u9fff]/.test(String(option.description))));
      assert.notDeepEqual(chinese, english);
    }
    for (const service of ["attio", "reddit"]) {
      const detail = await team.getService(service, { locale: "zh" });
      assert.ok(Array.isArray(detail.oauthClientConfig?.oauthScopes));
    }
  });
});

describe("real OOMOL custom OAuth application", { skip: process.env.WAKA_REAL_OAUTH_CONFIG === "1" ? false : "set WAKA_REAL_OAUTH_CONFIG=1" }, () => {
  it("creates, reads and isolates an Attio application in waka-dev, then removes the test configuration", async () => {
    const config = oomolProjectConfigFromEnv();
    assert.ok(config);
    const headers: Record<string, string> = { authorization: `Bearer ${config.teamApiKey}` };
    if (config.organizationName) headers["x-oo-organization-name"] = config.organizationName;
    const projectsResponse = await fetch(`${config.baseUrl}/v1/saas/projects`, { headers, signal: AbortSignal.timeout(15_000) });
    assert.equal(projectsResponse.status, 200);
    const projects = await projectsResponse.json() as { data?: { id: string; name: string }[] };
    assert.equal(projects.data?.find((p) => p.id === config.projectId)?.name, "waka-dev", "only the documented development project is allowed");
    const project = new OomolProjectClient(config);
    const organizationId = randomUUID();
    const slug = organizationOAuthConfigSlug(organizationId, "attio");
    const redirectUri = "https://waka-oauth-test.example/api/connector-oauth/callback";
    const input = { service: "attio", slug, client: { clientId: "waka-contract-test-unregistered", clientSecret: `waka-test-${randomUUID()}`, redirectUri } };
    try {
      const created = await project.createCustomOAuthConfig(input);
      const listed = await project.listProviderConfigs();
      assert.equal(findOrganizationOAuthConfig(listed, organizationId, "attio")?.id, created.id);
      assert.equal(findOrganizationOAuthConfig(listed, randomUUID(), "attio"), null);
      assert.equal(JSON.stringify(listed).includes(input.client.clientSecret), false);
      const response = await fetch(`${config.baseUrl}/v1/saas/projects/${config.projectId}/provider-configs`, { headers, signal: AbortSignal.timeout(15_000) });
      assert.equal(response.status, 200);
      const data = await response.json() as { data: { id: string; callbackUrl: string }[] };
      assert.equal(data.data.find((row) => row.id === created.id)?.callbackUrl, redirectUri);
      await assert.rejects(() => project.createCustomOAuthConfig(input));
    } finally {
      // The unregistered test client is never authorized. Remove only this run's exact remote config.
      const listed = await project.listProviderConfigs();
      const own = listed.find((row) => row.slug === slug && row.service === "attio" && row.authType === "oauth2");
      if (own) {
        const response = await fetch(`${config.baseUrl}/v1/saas/projects/${encodeURIComponent(config.projectId)}/provider-configs/${encodeURIComponent(own.id)}`, { method: "DELETE", headers, signal: AbortSignal.timeout(15_000) });
        assert.ok(response.ok, "test provider config cleanup must succeed");
        assert.equal((await project.listProviderConfigs()).some((row) => row.id === own.id), false);
      }
    }
  });
});

function client(): OomolTeamClient {
  const config = oomolTeamConfigFromEnv();
  if (!config) throw new Error("OOMOL_PERSONAL_API_KEY is required");
  return new OomolTeamClient(config);
}

function operationType(result: unknown): string | undefined {
  const record = result && typeof result === "object" ? (result as { structuredContent?: { action?: { operationType?: string } } }) : {};
  return record.structuredContent?.action?.operationType;
}

describe("real OOMOL team connector", { skip: enabled ? false : "set WAKA_REAL_CONNECTOR=1" }, () => {
  it("lists services", async (t) => {
    if (!oomolTeamConfigFromEnv()) {
      t.skip("OOMOL_PERSONAL_API_KEY is required");
      return;
    }
    const listed = await client().listServices({ q: "github" });
    assert.ok(listed.totalCount >= 1);
    assert.ok(listed.services.some((service) => service.service === "github"));
    const github = listed.services.find((service) => service.service === "github");
    assert.ok(github?.authTypes.includes("oauth2"));
    console.log(`github search totalCount=${listed.totalCount}`);
  });

  it("lists a service's actions with their input schemas", async (t) => {
    if (!oomolTeamConfigFromEnv()) {
      t.skip("OOMOL_PERSONAL_API_KEY is required");
      return;
    }
    type Action = { actionId?: string; id?: string; inputSchema?: { required?: string[] } };
    const list = async (service: string) => await client().listActions(service) as Action[];
    const actions = await list("notion");
    const update = actions.find((action) => (action.actionId ?? action.id) === "notion.update_page");
    assert.deepEqual(update?.inputSchema?.required, ["pageId"]);
    const found = await client().mcp("tools/call", { name: "connector_search_actions", arguments: { q: "update page", service: "notion", limit: 1 } }) as { structuredContent?: { actions?: object[] } };
    const [hit] = found.structuredContent?.actions ?? [];
    assert.ok(hit);
    console.log(`fields of a search hit: ${Object.keys(hit).join(", ")}`);
    // The tip for posthog.run_query in connector-search.ts names these two.
    const posthog = (await list("posthog")).map((action) => action.actionId ?? action.id);
    for (const name of ["posthog.run_query", "posthog.list_property_definitions"]) assert.ok(posthog.includes(name), name);
  });

  it("reads operationType for a GitHub read and a destructive action", async (t) => {
    if (!oomolTeamConfigFromEnv()) {
      t.skip("OOMOL_PERSONAL_API_KEY is required");
      return;
    }
    const team = client();
    const read = await team.mcp("tools/call", {
      name: "connector_get_action",
      arguments: { actionId: "github.get_user" },
    });
    const destructive = await team.mcp("tools/call", {
      name: "connector_get_action",
      arguments: { actionId: "github.delete_repository" },
    });
    assert.equal(operationType(read), "read");
    assert.equal(operationType(destructive), "destructive");
    console.log("github.get_user=read github.delete_repository=destructive");
  });
});
