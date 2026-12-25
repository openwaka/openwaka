import {
  asRecord,
  asString,
  DEFAULT_OOMOL_CONNECTOR_BASE_URL,
  linkDeadline,
  OomolConnectorError,
  publicErrorCode,
  readBoundedText,
  scrubSecrets,
} from "./http";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const MCP_ACCEPT = "application/json, text/event-stream";

export type OomolTeamConfig = {
  baseUrl: string;
  /** Team key for server-side use only. */
  apiKey: string;
  /** Use the deployment operator's OOMOL team. Ignore team names supplied by Waka users or the model. */
  organizationName?: string;
  fetchImpl?: typeof fetch;
};

export type TeamCallOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  locale?: "en" | "zh";
};

export type ListServicesQuery = {
  q?: string;
  service?: string;
};

export type CatalogCategory = {
  id: string;
  displayName: string;
};

export type ServiceSummary = {
  service: string;
  displayName: string;
  searchAliases: string[];
  iconUrl: string | null;
  homepageUrl: string | null;
  categories: CatalogCategory[];
  authTypes: string[];
  /** Include the description only when OOMOL supplies one. */
  description?: string | null;
};

export type ServiceList = {
  services: ServiceSummary[];
  totalCount: number;
};

type CredentialField = {
  key: string;
  label: string | null;
  required: boolean;
  secret: boolean;
  description?: string | null;
};

/**
 * Hosted oauthClientConfig. Validate identity fields and pass the rest through.
 * clientConfigFields describes application fields and per-connection inputs.
 */
type OAuthClientConfig = {
  service: string;
  /** default_only uses the OOMOL-hosted OAuth client. user_optional accepts one from the caller instead. user_required needs it. */
  clientConfigPolicy: string;
  configured: boolean;
  /** default means the hosted client is configured. unconfigured cannot connect yet. */
  nextConnectSource?: string;
  clientConfigFields?: unknown;
  authorizationOptions?: unknown;
} & Record<string, unknown>;

export type ServiceDetail = ServiceSummary & {
  apiKeyConfig: { label: string | null; description?: string | null; fields: CredentialField[] } | null;
  customCredentialConfig: { fields: CredentialField[] } | null;
  oauthClientConfig: OAuthClientConfig | null;
};

/**
 * Thin client using the team key for catalog and action metadata from the hosted /v1 API.
 * Connections, disconnections and execution are handled elsewhere. Ignore caller-supplied teamName.
 */
export class OomolTeamClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly organizationName?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: OomolTeamConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.organizationName = config.organizationName?.trim() || undefined;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async listServices(query?: ListServicesQuery, options?: TeamCallOptions): Promise<ServiceList> {
    const params = new URLSearchParams();
    if (query?.q) params.set("q", query.q);
    if (query?.service) params.set("service", query.service);
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    const payload = await this.send(`/v1/providers${suffix}`, { method: "GET" }, options);
    const data = payload.data;
    if (!Array.isArray(data)) {
      throw new OomolConnectorError(502, "invalid_response", "Service list was not returned.");
    }
    const services = data.map((item) => parseServiceSummary(item));
    const totalCount = readTotalCount(payload.meta, services.length);
    return { services, totalCount };
  }

  async getService(service: string, options?: TeamCallOptions): Promise<ServiceDetail> {
    const payload = await this.send(`/v1/providers/${encodeURIComponent(service)}`, { method: "GET" }, options);
    return parseServiceDetail(payload.data);
  }

  /** Every action of a service, each with its input schema. The schemas in MCP search and list results are not documented. */
  async listActions(service: string, options?: TeamCallOptions): Promise<Record<string, unknown>[]> {
    const { data } = await this.send(`/v1/actions?service=${encodeURIComponent(service)}`, { method: "GET" }, options);
    if (!Array.isArray(data)) throw new OomolConnectorError(502, "invalid_response", "Action list was not returned.");
    return data.flatMap((item) => {
      const action = asRecord(item);
      return action ? [action] : [];
    });
  }

  /**
   * Use JSON-RPC POST /v1/mcp only for search and action metadata. Reject connector_execute_action before sending.
   * Tool failures (isError) throw OomolConnectorError without exposing the key in its message.
   * Drop any caller-supplied teamName on params or arguments before sending.
   */
  async mcp(method: string, params?: unknown, options?: TeamCallOptions): Promise<unknown> {
    if (isExecuteCall(method, params)) {
      throw new OomolConnectorError(502, "invalid_input", "Team MCP does not execute actions.");
    }
    const payload = await this.send(
      "/v1/mcp",
      {
        method: "POST",
        body: { jsonrpc: "2.0", id: 1, method, params: omitCallerTeamName(params) },
        accept: MCP_ACCEPT,
      },
      options,
    );
    const secrets = this.knownSecrets();
    const rpcError = asRecord(payload.error);
    if (rpcError) {
      throw new OomolConnectorError(
        502,
        redactedErrorCode(asString(rpcError.code) ?? "request_failed", secrets),
        scrubSecrets(asString(rpcError.message) ?? "Connector request failed.", secrets),
      );
    }
    const result = payload.result;
    const record = asRecord(result);
    if (record?.isError === true) {
      const structured = asRecord(record.structuredContent);
      const code = asString(structured?.errorCode) ?? "request_failed";
      const message = asString(structured?.message) ?? asString(record.message) ?? "Connector request failed.";
      throw new OomolConnectorError(502, redactedErrorCode(code, secrets), scrubSecrets(message, secrets));
    }
    return result ?? null;
  }

  private async send(
    path: string,
    init: { method: string; body?: unknown; accept?: string },
    options?: TeamCallOptions,
    extraSecrets: readonly string[] = [],
  ): Promise<Record<string, unknown>> {
    const secrets = this.knownSecrets(extraSecrets);
    const headers = new Headers();
    headers.set("authorization", `Bearer ${this.apiKey}`);
    if (this.organizationName) headers.set("x-oo-organization-name", this.organizationName);
    headers.set("accept", init.accept ?? "application/json");
    if (options?.locale) headers.set("accept-language", options.locale === "zh" ? "zh-CN" : "en-US");
    if (init.body !== undefined) headers.set("content-type", "application/json");
    const deadline = linkDeadline(options?.signal, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: deadline.signal,
      });
      const text = await readBoundedText(response, options?.maxBytes ?? DEFAULT_MAX_BYTES, deadline.signal);
      let parsed: unknown = {};
      if (text) {
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          const code = response.status === 401 ? "unauthorized" : "invalid_response";
          throw new OomolConnectorError(response.status === 401 ? 401 : 502, code, "Connector request failed.", undefined, response.status);
        }
      }
      const payload = asRecord(parsed) ?? {};
      const failure = readFailure(response.status, payload);
      if (failure) {
        throw new OomolConnectorError(
          response.status,
          redactedErrorCode(failure.code, secrets),
          scrubSecrets(failure.message, secrets),
        );
      }
      return payload;
    } catch (error) {
      if (error instanceof OomolConnectorError) throw error;
      if (deadline.signal.aborted) {
        throw new OomolConnectorError(504, "timeout", "Connector request timed out.");
      }
      const message = error instanceof Error ? error.message : "Connector request failed.";
      throw new OomolConnectorError(502, "network", scrubSecrets(message, secrets));
    } finally {
      deadline.cancel();
    }
  }

  private knownSecrets(extra: readonly string[] = []): string[] {
    return [this.apiKey, ...extra];
  }
}

export function oomolTeamConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OomolTeamConfig | null {
  const apiKey = env.OOMOL_PERSONAL_API_KEY?.trim();
  if (!apiKey) return null;
  const baseUrl = (env.OOMOL_CONNECTOR_BASE_URL?.trim() || DEFAULT_OOMOL_CONNECTOR_BASE_URL).replace(/\/+$/, "");
  const organizationName = env.OOMOL_ORGANIZATION_NAME?.trim() || undefined;
  return { baseUrl, apiKey, organizationName };
}

function isExecuteCall(method: string, params: unknown): boolean {
  if (method !== "tools/call") return false;
  const record = asRecord(params);
  return asString(record?.name) === "connector_execute_action";
}

/** Remove teamName only from the tool arguments. Preserve a field of that name inside action input. */
function omitCallerTeamName(params: unknown): unknown {
  const record = asRecord(params);
  if (!record) return params ?? {};
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === "teamName") continue;
    copy[key] = key === "arguments" ? omitArgumentTeamName(value) : value;
  }
  return copy;
}

function omitArgumentTeamName(value: unknown): unknown {
  const record = asRecord(value);
  if (!record) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (key === "teamName") continue;
    copy[key] = item;
  }
  return copy;
}

function readFailure(status: number, payload: Record<string, unknown>): { code: string; message: string } | null {
  if (payload.success === false || status < 200 || status >= 300) {
    return {
      code: asString(payload.errorCode) ?? "request_failed",
      message: asString(payload.errorMessage) ?? asString(payload.message) ?? "Connector request failed.",
    };
  }
  return null;
}

function readTotalCount(meta: unknown, fallback: number): number {
  const record = asRecord(meta);
  const total = record?.totalCount;
  return typeof total === "number" && Number.isFinite(total) ? total : fallback;
}

function parseServiceSummary(value: unknown): ServiceSummary {
  const row = asRecord(value);
  const service = row ? asString(row.service) : null;
  const displayName = row ? asString(row.displayName) : null;
  if (!row || !service || !displayName || !Array.isArray(row.authTypes) || !Array.isArray(row.categories)) {
    throw new OomolConnectorError(502, "invalid_response", "Service list is missing required fields.");
  }
  const categories = row.categories.flatMap((item) => {
    const category = asRecord(item);
    const id = category ? asString(category.id) : null;
    const name = category ? asString(category.displayName) : null;
    if (!id || !name) return [];
    return [{ id, displayName: name }];
  });
  return {
    service,
    displayName,
    searchAliases: Array.isArray(row.searchAliases)
      ? row.searchAliases.filter((item): item is string => typeof item === "string")
      : [],
    iconUrl: typeof row.iconUrl === "string" ? row.iconUrl : null,
    homepageUrl: typeof row.homepageUrl === "string" ? row.homepageUrl : null,
    categories,
    authTypes: row.authTypes.filter((item): item is string => typeof item === "string"),
    ...(typeof row.description === "string" && row.description.trim() ? { description: row.description.trim() } : {}),
  };
}

function parseServiceDetail(value: unknown): ServiceDetail {
  const summary = parseServiceSummary(value);
  const row = asRecord(value);
  if (!row || !("oauthClientConfig" in row)) {
    throw new OomolConnectorError(502, "invalid_response", "Service detail is missing OAuth config.");
  }
  return {
    ...summary,
    apiKeyConfig: parseApiKeyConfig(row.apiKeyConfig),
    customCredentialConfig: parseCustomConfig(row.customCredentialConfig),
    oauthClientConfig: parseOAuthConfig(row.oauthClientConfig),
  };
}

function parseApiKeyConfig(value: unknown): ServiceDetail["apiKeyConfig"] {
  if (value === null) return null;
  const row = asRecord(value);
  if (!row) throw new OomolConnectorError(502, "invalid_response", "API key config is invalid.");
  const extra = Array.isArray(row.extraFields) ? row.extraFields.map((field) => parseField(field)) : [];
  return {
    label: typeof row.label === "string" ? row.label : null,
    description: typeof row.description === "string" ? row.description : null,
    fields: extra,
  };
}

function parseCustomConfig(value: unknown): ServiceDetail["customCredentialConfig"] {
  if (value === null) return null;
  const row = asRecord(value);
  if (!row || !Array.isArray(row.fields)) {
    throw new OomolConnectorError(502, "invalid_response", "Custom credential config is invalid.");
  }
  return { fields: row.fields.map((field) => parseField(field)) };
}

function parseOAuthConfig(value: unknown): OAuthClientConfig | null {
  if (value === null) return null;
  const row = asRecord(value);
  const service = row ? asString(row.service) : null;
  const clientConfigPolicy = row ? asString(row.clientConfigPolicy) : null;
  const configured = row?.configured;
  if (!row || !service || !clientConfigPolicy || (row.nextConnectSource !== undefined && !asString(row.nextConnectSource)) || typeof configured !== "boolean") {
    throw new OomolConnectorError(502, "invalid_response", "OAuth client config is invalid.");
  }
  return { ...row, service, clientConfigPolicy, configured };
}

function parseField(value: unknown): CredentialField {
  const row = asRecord(value);
  const key = row ? asString(row.key) : null;
  if (!row || !key) throw new OomolConnectorError(502, "invalid_response", "Credential field is invalid.");
  return {
    key,
    label: typeof row.label === "string" ? row.label : null,
    required: row.required === true,
    secret: row.secret === true,
    description: typeof row.description === "string" ? row.description : null,
  };
}

function redactedErrorCode(code: string, secrets: readonly string[]): string {
  const leaked = secrets.some((secret) => secret.length > 0 && code.includes(secret));
  return leaked ? "connector_failed" : publicErrorCode(code);
}
