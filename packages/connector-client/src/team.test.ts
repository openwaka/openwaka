import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, describe, it } from "node:test";

import { OomolConnectorError } from "./http";
import { FakeOomolTeamClient } from "@waka/connector-client/testing";
import { OomolTeamClient, oomolTeamConfigFromEnv } from "./team";

const apiKey = "oo_team_test_key_not_logged";

describe("oomolTeamConfigFromEnv", () => {
  it("reads the team key and does not require the project key", () => {
    assert.equal(oomolTeamConfigFromEnv({}), null);
    const config = oomolTeamConfigFromEnv({ OOMOL_PERSONAL_API_KEY: `  ${apiKey}  ` });
    assert.equal(config?.baseUrl, "https://connector.oomol.com");
    assert.equal(config?.apiKey, apiKey);
    assert.equal(config?.organizationName, undefined);
    assert.equal(oomolTeamConfigFromEnv({ OOMOL_PERSONAL_API_KEY: apiKey, OOMOL_ORGANIZATION_NAME: "  " })?.organizationName, undefined);
    assert.equal(oomolTeamConfigFromEnv({ OOMOL_PERSONAL_API_KEY: apiKey, OOMOL_ORGANIZATION_NAME: "  operator-team  " })?.organizationName, "operator-team");
  });
});

describe("FakeOomolTeamClient", () => {
  it("replays catalog fixtures and does not execute through team MCP", async () => {
    const fake = new FakeOomolTeamClient();
    const shopee = await fake.getService("shopee");
    const fields = shopee.oauthClientConfig?.clientConfigFields as Array<{ key: string; location: string }>;
    assert.equal(fields.find((field) => field.key === "partnerKey")?.location, "secretExtra");
    assert.equal(fields.find((field) => field.key === "environment")?.location, "extra");
    const github = await fake.getService("github");
    const options = github.oauthClientConfig?.authorizationOptions as Array<{ id: string; risk: string }>;
    assert.equal(options.find((option) => option.id === "delete_repo")?.risk, "destructive");

    const read = await fake.mcp("tools/call", {
      name: "connector_get_action",
      arguments: { actionId: "document_service.get_document", teamName: "not-forwarded" },
    });
    const action = (read as { structuredContent: { action: Record<string, unknown> } }).structuredContent.action;
    assert.equal(action.operationType, "read");
    assert.equal(typeof action.description, "string");
    assert.ok(action.inputSchema);
    assert.ok(action.outputSchema);
    assert.ok(Array.isArray(action.requiredScopes));
    assert.ok(Array.isArray(action.providerPermissions));
    const destructive = await fake.mcp("tools/call", {
      name: "connector_get_action",
      arguments: { actionId: "document_service.revert_document" },
    });
    assert.equal(
      (destructive as { structuredContent: { action: { operationType: string } } }).structuredContent.action.operationType,
      "destructive",
    );
    await assert.rejects(
      () => fake.mcp("tools/call", { name: "connector_execute_action", arguments: { actionId: "document_service.get_document" } }),
      (error: unknown) => error instanceof OomolConnectorError && error.errorCode === "invalid_input",
    );
    assert.equal(JSON.stringify(fake.calls).includes(apiKey), false);
    assert.equal(JSON.stringify(fake.calls).includes("not-forwarded"), false);
  });
});

describe("OomolTeamClient", () => {
  it("requests localized permission metadata per call without sharing language state", async () => {
    const options = JSON.parse(readFileSync(new URL("./oauth-scope-fixtures.json", import.meta.url), "utf8"));
    const languages: Array<string | null> = [];
    const client = new OomolTeamClient({ baseUrl: "https://connector.test", apiKey, fetchImpl: async (_input, init) => {
      const language = new Headers(init?.headers).get("accept-language");
      languages.push(language);
      return new Response(JSON.stringify({ data: {
        service: "github", displayName: "GitHub", searchAliases: [], iconUrl: null, homepageUrl: null, categories: [], authTypes: ["oauth2"],
        apiKeyConfig: null, customCredentialConfig: null,
        oauthClientConfig: { service: "github", configured: true, clientConfigPolicy: "default_only", nextConnectSource: "default", authorizationOptions: options[language === "zh-CN" ? "zh" : "en"] },
      } }));
    } });
    const [chinese, english, unspecified] = await Promise.all([client.getService("github", { locale: "zh" }), client.getService("github", { locale: "en" }), client.getService("github")]);
    assert.deepEqual(languages, ["zh-CN", "en-US", null]);
    assert.deepEqual(chinese.oauthClientConfig?.authorizationOptions, options.zh);
    assert.deepEqual(english.oauthClientConfig?.authorizationOptions, options.en);
    assert.deepEqual(unspecified.oauthClientConfig?.authorizationOptions, options.en);
  });

  it("uses the configured OOMOL team for metadata without accepting caller team selection", async () => {
    const calls: string[] = [];
    const client = new OomolTeamClient({
      baseUrl: "https://connector.test", apiKey, organizationName: "operator-team",
      fetchImpl: async (input, init) => {
        assert.equal(new Headers(init?.headers).get("x-oo-organization-name"), "operator-team");
        const path = new URL(String(input)).pathname;
        calls.push(path);
        if (path === "/v1/providers" || path === "/v1/actions") return new Response(JSON.stringify({ data: [] }));
        const body = JSON.parse(String(init?.body));
        assert.equal(body.params.teamName, undefined);
        assert.equal(body.params.arguments.teamName, undefined);
        return new Response(JSON.stringify({ result: { isError: false } }));
      },
    });
    await client.listServices();
    await client.listActions("gmail");
    await client.mcp("tools/call", { name: "connector_get_action", teamName: "other-team", arguments: { actionId: "gmail.messages.list", teamName: "other-team" } });
    assert.deepEqual(calls, ["/v1/providers", "/v1/actions", "/v1/mcp"]);
  });

  const shopeeOAuth = {
    service: "shopee",
    clientConfigPolicy: "default_only",
    tokenEndpointAuthMethod: "none",
    configured: true,
    nextConnectSource: "default",
    oauthScopes: ["all"],
    clientConfigFields: [
      { key: "partnerKey", label: "Partner Key", location: "secretExtra", inputType: "password", required: true },
      {
        key: "environment",
        label: "Environment",
        location: "extra",
        inputType: "text",
        required: true,
        defaultValue: "production",
      },
    ],
    authorizationOptions: [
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
  const documentOAuth = {
    service: "document_service",
    clientConfigPolicy: "user_required",
    tokenEndpointAuthMethod: "client_secret_post",
    configured: false,
    nextConnectSource: "unconfigured",
    oauthScopes: ["document:read"],
  };
  const requests: Array<{ method: string; url: string; authorization: string; accept: string; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        authorization: req.headers.authorization ?? "",
        accept: String(req.headers.accept ?? ""),
        body,
      });
      const url = req.url ?? "";
      if (url === "/v1/providers?q=document_service") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            success: true,
            message: "OK",
            data: [
              {
                service: "document_service",
                displayName: "Document Service",
                searchAliases: ["documents", "文档"],
                iconUrl: "https://example.test/document-service.svg",
                homepageUrl: "https://example.test",
                categories: [{ id: "communication", displayName: "Communication" }],
                authTypes: ["oauth2"],
              },
            ],
            meta: { totalCount: 3 },
          }),
        );
        return;
      }
      if (url === "/v1/providers/document_service") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            success: true,
            message: "OK",
            data: {
              service: "document_service",
              displayName: "Document Service",
              searchAliases: ["documents"],
              iconUrl: null,
              homepageUrl: "https://example.test",
              categories: [{ id: "communication", displayName: "Communication" }],
              authTypes: ["oauth2"],
              apiKeyConfig: null,
              customCredentialConfig: null,
              federatedCredentialConfig: null,
              oauthClientConfig: documentOAuth,
            },
          }),
        );
        return;
      }
      if (url === "/v1/providers/github") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            success: true,
            message: "OK",
            data: {
              service: "github",
              displayName: "GitHub",
              searchAliases: [],
              iconUrl: null,
              homepageUrl: "https://github.com",
              categories: [],
              authTypes: ["oauth2"],
              apiKeyConfig: null,
              customCredentialConfig: null,
              oauthClientConfig: {
                service: "github",
                clientConfigPolicy: "default_only",
                configured: true,
                nextConnectSource: "default",
              },
            },
          }),
        );
        return;
      }
      if (url === "/v1/providers/shopee") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            success: true,
            message: "OK",
            data: {
              service: "shopee",
              displayName: "Shopee",
              searchAliases: [],
              iconUrl: null,
              homepageUrl: "https://shopee.com",
              categories: [],
              authTypes: ["oauth2"],
              apiKeyConfig: null,
              customCredentialConfig: null,
              oauthClientConfig: shopeeOAuth,
            },
          }),
        );
        return;
      }
      if (url === "/v1/mcp" && req.method === "POST") {
        const parsed = JSON.parse(body) as { method: string; params: { name: string; arguments: { actionId: string } } };
        const actionId = parsed.params.arguments.actionId;
        if (actionId === "document_service.revert_document") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                isError: false,
                structuredContent: { action: { id: actionId, operationType: "destructive" } },
              },
            }),
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              isError: true,
              structuredContent: { errorCode: apiKey, message: `leaked ${apiKey}` },
            },
          }),
        );
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ errorCode: "provider_not_found", errorMessage: "provider missing not found" }));
    });
  });

  let baseUrl = "";

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("lists services, reads action metadata, and does not execute", async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = new OomolTeamClient({ baseUrl, apiKey });

    const listed = await client.listServices({ q: "document_service" });
    assert.equal(listed.totalCount, 3);
    assert.equal(listed.services[0]?.service, "document_service");
    assert.deepEqual(listed.services[0]?.authTypes, ["oauth2"]);
    assert.equal(requests[0]?.authorization, `Bearer ${apiKey}`);
    assert.equal(requests[0]?.url, "/v1/providers?q=document_service");

    const document = await client.getService("document_service");
    assert.deepEqual(document.oauthClientConfig, documentOAuth);
    const shopee = await client.getService("shopee");
    assert.deepEqual(shopee.oauthClientConfig, shopeeOAuth);

    const sent = requests.length;
    await assert.rejects(
      () => client.mcp("tools/call", { name: "connector_execute_action", arguments: { actionId: "document_service.get_document", appId: "app_bot" } }),
      (error: unknown) => {
        assert.ok(error instanceof OomolConnectorError);
        assert.equal(error.errorCode, "invalid_input");
        assert.equal(error.message.includes(apiKey), false);
        return true;
      },
    );
    assert.equal(requests.length, sent);

    const destructive = await client.mcp("tools/call", {
      name: "connector_get_action",
      arguments: { actionId: "document_service.revert_document", teamName: "not-the-team", input: { teamName: "keep-me" } },
      teamName: "also-not",
    });
    assert.equal(
      (destructive as { structuredContent: { action: { operationType: string } } }).structuredContent.action.operationType,
      "destructive",
    );
    assert.match(requests.at(-1)?.accept ?? "", /text\/event-stream/);
    const mcpBody = JSON.parse(requests.at(-1)?.body ?? "{}") as {
      params: { teamName?: string; arguments: { teamName?: string; actionId?: string; input?: { teamName?: string } } };
    };
    assert.equal(mcpBody.params.teamName, undefined);
    assert.equal(mcpBody.params.arguments.teamName, undefined);
    assert.equal(mcpBody.params.arguments.actionId, "document_service.revert_document");
    assert.equal(mcpBody.params.arguments.input?.teamName, "keep-me");
    assert.equal(JSON.stringify(mcpBody).includes("not-the-team"), false);
    assert.equal(JSON.stringify(mcpBody).includes("also-not"), false);
    await assert.rejects(
      () => client.mcp("tools/call", { name: "connector_get_action", arguments: { actionId: "document_service.get_document" } }),
      (error: unknown) => {
        assert.ok(error instanceof OomolConnectorError);
        assert.equal(error.message.includes(apiKey), false);
        assert.equal(error.errorCode.includes(apiKey), false);
        assert.equal(error.errorCode, "connector_failed");
        return true;
      },
    );
  });
});
