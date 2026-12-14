import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";

import { OomolProjectClient, OomolTeamClient } from "@waka/connector-client";

const FIXTURE_PROJECT_ID = "proj_fixture";
const githubScopeOptions = JSON.parse(readFileSync(new URL("../../../../packages/connector-client/src/oauth-scope-fixtures.json", import.meta.url), "utf8"));

type Recorded = { method: string; path: string; body: Record<string, unknown> | null; language: string | undefined };

type RequestState = {
  connectionRequestId: string;
  service: string;
  status: string;
  appId: string | null;
  projectId: string;
  providerConfigId: string;
  externalUserId: string;
  authorizationUrl: string;
  connectedAccountId: string | null;
  accountLabel: string | null;
};

type ProviderConfigRow = {
  id: string;
  service: string;
  authType: string;
  slug: string;
  displayName: string;
  oauthConfig?: { clientConfigSource: unknown };
};

type Hold = { match: (call: Recorded) => boolean; entered: () => void; gate: Promise<void> };

/**
 * Drive the real OomolTeamClient with recorded HTTP responses.
 * Test public methods and request bodies without inspecting the fake's internal tables.
 */
export class CatalogTeamFixture {
  readonly recorded: Recorded[] = [];
  readonly oauthRequestIds: string[] = [];
  readonly deletedAppIds: string[] = [];
  private readonly requests = new Map<string, RequestState>();
  private readonly apps = new Set<string>();
  private readonly releases: Array<() => void> = [];
  private holds: Hold[] = [];
  private failNext: { method: "POST" | "GET"; pathIncludes: string; errorCode: string; errorMessage: string; status: number } | null = null;
  private server: Server | null = null;
  private baseUrl = "";
  private seq = 0;
  private readonly configs: ProviderConfigRow[] = [];

  async start(): Promise<OomolTeamClient> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    this.baseUrl = `http://127.0.0.1:${port}`;
    return new OomolTeamClient({
      baseUrl: this.baseUrl,
      apiKey: "fixture-team-key",
    });
  }

  projectClient(): OomolProjectClient {
    if (!this.baseUrl) throw new Error("fixture is not listening");
    return new OomolProjectClient({
      baseUrl: this.baseUrl,
      projectApiKey: "fixture-project-key",
      projectId: FIXTURE_PROJECT_ID,
      teamApiKey: "fixture-team-key",
    });
  }

  async close() {
    for (const release of this.releases) release();
    this.releases.length = 0;
    this.holds = [];
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  holdNext(match: (call: Recorded) => boolean): { entered: Promise<void>; release: () => void } {
    let entered!: () => void;
    let release!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    this.releases.push(release);
    this.holds.push({ match, entered, gate });
    return { entered: enteredPromise, release };
  }

  failNextPost(pathIncludes: string, errorCode: string, errorMessage: string, status = 502) {
    this.failNext = { method: "POST", pathIncludes, errorCode, errorMessage, status };
  }

  failNextGet(pathIncludes: string, errorCode: string, errorMessage: string, status = 502) {
    this.failNext = { method: "GET", pathIncludes, errorCode, errorMessage, status };
  }

  markConnected(id: string, appId: string, accountLabel: string | null = null) {
    const row = this.requests.get(id);
    if (!row) throw new Error("missing connection request");
    row.status = "connected";
    row.appId = appId;
    row.connectedAccountId = appId;
    row.accountLabel = accountLabel;
    this.apps.add(appId);
  }

  setConnectionRequest(
    id: string,
    patch: Partial<Pick<RequestState, "service" | "status" | "appId" | "externalUserId" | "providerConfigId" | "projectId">>,
  ) {
    const row = this.requests.get(id);
    if (!row) throw new Error("missing connection request");
    Object.assign(row, patch);
  }

  hasApp(appId: string): boolean {
    return this.apps.has(appId);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    try {
      const url = new URL(req.url ?? "/", "http://fixture.local");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const text = Buffer.concat(chunks).toString("utf8");
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      const recorded = { method: req.method ?? "GET", path: url.pathname, body, language: req.headers["accept-language"] };
      this.recorded.push(recorded);
      if (this.failNext && recorded.method === this.failNext.method && url.pathname.includes(this.failNext.pathIncludes)) {
        const fail = this.failNext;
        this.failNext = null;
        writeJson(res, fail.status, { success: false, errorCode: fail.errorCode, errorMessage: fail.errorMessage });
        return;
      }
      const prepared = this.prepare(recorded.method, url.pathname, body, recorded.language);
      const holdIndex = this.holds.findIndex((hold) => hold.match(recorded));
      if (holdIndex >= 0) {
        const hold = this.holds.splice(holdIndex, 1)[0]!;
        hold.entered();
        await hold.gate;
      }
      if (!prepared) {
        writeJson(res, 404, { success: false, errorCode: "not_found", errorMessage: "not found" });
        return;
      }
      writeJson(res, prepared.status, prepared.payload);
    } catch {
      writeJson(res, 500, { success: false, errorCode: "invalid_response", errorMessage: "fixture failed" });
    }
  }

  private prepare(method: string, path: string, body: Record<string, unknown> | null, language?: string): { status: number; payload: unknown } | null {
    const configPath = `/v1/saas/projects/${FIXTURE_PROJECT_ID}/provider-configs`;
    if (method === "GET" && path === configPath) {
      return { status: 200, payload: { success: true, message: "OK", data: this.configs.map((row) => ({ ...row })) } };
    }
    if (method === "POST" && path === configPath) {
      const slug = typeof body?.slug === "string" ? body.slug : "";
      const existing = this.configs.find((row) => row.slug === slug);
      if (existing) {
        return { status: 409, payload: { success: false, errorCode: "conflict", errorMessage: "slug exists" } };
      }
      const row: ProviderConfigRow = {
        id: `pc_${(this.seq += 1)}`,
        service: typeof body?.service === "string" ? body.service : "",
        authType: typeof body?.authType === "string" ? body.authType : "",
        slug,
        displayName: typeof body?.displayName === "string" ? body.displayName : slug,
        ...(body?.oauth && typeof body.oauth === "object" ? { oauthConfig: { clientConfigSource: (body.oauth as Record<string, unknown>).clientConfigSource } } : {}),
      };
      this.configs.push(row);
      return { status: 200, payload: { success: true, message: "OK", data: row } };
    }
    if (method === "DELETE" && path.startsWith(`${configPath}/`)) {
      const index = this.configs.findIndex((row) => row.id === decodeURIComponent(path.slice(configPath.length + 1)));
      if (index < 0) return { status: 404, payload: { success: false, errorCode: "not_found", errorMessage: "unknown provider config" } };
      this.configs.splice(index, 1);
      return { status: 200, payload: { success: true, message: "OK", data: { deleted: true } } };
    }
    if (method === "POST" && path === "/v1/saas/connected-accounts/link") {
      const id = `req_${(this.seq += 1)}`;
      const providerConfigId = typeof body?.providerConfigId === "string" ? body.providerConfigId : "";
      const userId = typeof body?.userId === "string" ? body.userId : "";
      const service = this.configs.find((row) => row.id === providerConfigId)?.service ?? "github";
      const request: RequestState = {
        connectionRequestId: id,
        service,
        status: "initiated",
        appId: null,
        projectId: FIXTURE_PROJECT_ID,
        providerConfigId,
        externalUserId: userId,
        authorizationUrl: `https://connector.oomol.com/oauth/${service}?request=${id}`,
        connectedAccountId: null,
        accountLabel: null,
      };
      this.requests.set(id, request);
      this.oauthRequestIds.push(id);
      return { status: 200, payload: { success: true, message: "OK", data: saasRequest(request) } };
    }
    if (method === "GET" && path.startsWith("/v1/saas/connection-requests/")) {
      const id = decodeURIComponent(path.slice("/v1/saas/connection-requests/".length));
      const row = this.requests.get(id);
      if (!row) return { status: 404, payload: { success: false, errorCode: "not_found", errorMessage: "unknown request" } };
      return { status: 200, payload: { success: true, message: "OK", data: saasRequest(row) } };
    }
    if (method === "POST" && (path === "/v1/saas/connected-accounts/api-key" || path === "/v1/saas/connected-accounts/custom-credential")) {
      const id = `app_${(this.seq += 1)}`;
      this.apps.add(id);
      return {
        status: 200,
        payload: {
          success: true,
          message: "OK",
          data: {
            id,
            projectId: FIXTURE_PROJECT_ID,
            providerConfigId: body?.providerConfigId,
            externalUserId: body?.userId,
            accountLabel: "fixture-account",
          },
        },
      };
    }
    if (method === "DELETE" && path.startsWith("/v1/saas/connected-accounts/")) {
      const accountId = decodeURIComponent(path.slice("/v1/saas/connected-accounts/".length));
      this.deletedAppIds.push(accountId);
      this.apps.delete(accountId);
      return { status: 200, payload: { success: true, message: "OK", data: { deleted: true, connectedAccountId: accountId } } };
    }
    if (method === "GET" && path === "/v1/providers") {
      return { status: 200, payload: { success: true, message: "OK", data: SERVICES, meta: { totalCount: SERVICES.length } } };
    }
    if (method === "GET" && path.startsWith("/v1/providers/")) {
      const service = decodeURIComponent(path.slice("/v1/providers/".length));
      const detail = SERVICES.find((item) => item.service === service);
      if (!detail) return { status: 404, payload: { success: false, errorCode: "not_found", errorMessage: "unknown service" } };
      const data = detail.service === "github" ? { ...detail, oauthClientConfig: { ...detail.oauthClientConfig, authorizationOptions: githubScopeOptions[language === "zh-CN" ? "zh" : "en"] } } : detail;
      return { status: 200, payload: { success: true, message: "OK", data } };
    }
    if (method === "POST" && /\/connect$/.test(path)) {
      const service = serviceFrom(path, "/connect");
      const id = `req_${this.seq += 1}`;
      this.requests.set(id, {
        connectionRequestId: id,
        service,
        status: "initiated",
        appId: null,
        projectId: FIXTURE_PROJECT_ID,
        providerConfigId: "",
        externalUserId: "",
        authorizationUrl: `https://connector.oomol.com/oauth/${service}?request=${id}`,
        connectedAccountId: null,
        accountLabel: null,
      });
      this.oauthRequestIds.push(id);
      return {
        status: 200,
        payload: {
          success: true,
          message: "OK",
          data: {
            authorizationUrl: `https://connector.oomol.com/oauth/${service}?request=${id}`,
            connectionRequestId: id,
            status: "initiated",
            stateHandle: `state_${id}`,
            expiresAt: "2026-10-20T04:00:00.000Z",
          },
        },
      };
    }
    if (method === "POST" && path.endsWith("/connect/api-key")) {
      return { status: 200, payload: connectionPayload(serviceFrom(path, "/connect/api-key"), "api_key", this.seq += 1) };
    }
    if (method === "POST" && path.endsWith("/connect/custom-credential")) {
      return { status: 200, payload: connectionPayload(serviceFrom(path, "/connect/custom-credential"), "custom_credential", this.seq += 1) };
    }
    if (method === "GET" && path.startsWith("/v1/connection-requests/")) {
      const id = decodeURIComponent(path.slice("/v1/connection-requests/".length));
      const row = this.requests.get(id);
      if (!row) return { status: 404, payload: { success: false, errorCode: "not_found", errorMessage: "unknown request" } };
      return {
        status: 200,
        payload: {
          success: true,
          message: "OK",
          data: {
            connectionRequestId: row.connectionRequestId,
            service: row.service,
            status: row.status,
            appId: row.appId,
            errorCode: null,
            errorMessage: null,
            expiresAt: "2026-10-20T04:00:00.000Z",
            createdAt: 0,
            updatedAt: 0,
          },
        },
      };
    }
    if (method === "DELETE" && path.startsWith("/v1/connections/by-id/")) {
      const appId = decodeURIComponent(path.slice("/v1/connections/by-id/".length));
      this.deletedAppIds.push(appId);
      this.apps.delete(appId);
      return { status: 200, payload: { success: true, message: "OK", data: {} } };
    }
    return null;
  }
}

function serviceFrom(path: string, suffix: string): string {
  const marker = "/v1/connections/";
  const start = path.indexOf(marker);
  const rest = start >= 0 ? path.slice(start + marker.length) : path;
  return decodeURIComponent(rest.slice(0, rest.length - suffix.length));
}

function connectionPayload(service: string, authType: string, seq: number) {
  return {
    success: true,
    message: "OK",
    data: {
      id: `app_${seq}`,
      service,
      status: "active",
      alias: null,
      authType,
      displayName: service,
      accountLabel: "team",
      isDefault: false,
      ownerType: "team",
    },
  };
}

function writeJson(res: ServerResponse, status: number, payload: unknown) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

function saasRequest(row: RequestState) {
  return {
    id: row.connectionRequestId,
    status: row.status,
    authorizationUrl: row.authorizationUrl,
    projectId: row.projectId,
    providerConfigId: row.providerConfigId,
    externalUserId: row.externalUserId,
    connectedAccountId: row.connectedAccountId,
    accountLabel: row.accountLabel,
  };
}

const SERVICES = [
  {
    service: "quickbooks",
    displayName: "QuickBooks Online",
    categories: [{ id: "finance", displayName: "Finance" }],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig: {
      service: "quickbooks",
      clientConfigPolicy: "user_required",
      configured: false,
      systemClientAvailable: false,
      oauthScopes: ["com.intuit.quickbooks.accounting"],
      scopeSelection: { supported: true, requiredScopes: [] },
      clientConfigFields: [
        { key: "environment", label: "Environment", location: "extra", inputType: "text", required: false, defaultValue: "production" },
      ],
    },
  },
  {
    service: "document_service",
    displayName: "Document Service",
    searchAliases: ["documents", "communication", "文档"],
    iconUrl: "https://example.test/document-service.svg",
    homepageUrl: "https://example.test",
    categories: [
      { id: "communication", displayName: "Communication" },
      { id: "productivity", displayName: "Productivity" },
    ],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig: {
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
    },
  },
  {
    service: "github",
    displayName: "GitHub",
    searchAliases: [],
    iconUrl: null,
    homepageUrl: "https://github.com",
    categories: [{ id: "developer", displayName: "Developer" }],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig: {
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
    },
  },
  {
    service: "notification_webhook",
    displayName: "Notification Webhook",
    searchAliases: ["webhook", "communication"],
    iconUrl: null,
    homepageUrl: "https://example.test",
    categories: [{ id: "communication", displayName: "Communication" }],
    authTypes: ["api_key"],
    apiKeyConfig: {
      label: "Webhook Token",
      extraFields: [{ key: "signingSecret", label: "Signing Secret", required: false, secret: true }],
    },
    customCredentialConfig: null,
    oauthClientConfig: null,
  },
  {
    service: "notification_app",
    displayName: "Notification App",
    searchAliases: ["communication"],
    iconUrl: null,
    homepageUrl: "https://example.test",
    categories: [{ id: "communication", displayName: "Communication" }],
    authTypes: ["custom_credential"],
    apiKeyConfig: null,
    customCredentialConfig: {
      fields: [
        { key: "appId", label: "App ID", required: true, secret: false },
        { key: "appSecret", label: "App Secret", required: true, secret: true },
      ],
    },
    oauthClientConfig: null,
  },
  {
    service: "shopee",
    displayName: "Shopee",
    searchAliases: [],
    iconUrl: null,
    homepageUrl: "https://open.shopee.com",
    categories: [{ id: "commerce", displayName: "Commerce" }],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig: {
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
    },
  },
];
