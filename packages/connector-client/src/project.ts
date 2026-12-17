import { createHash } from "node:crypto";
import { actionErrorDetail } from "./action-error-detail";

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
const REQUEST_STATUSES = new Set(["initiated", "connected", "failed", "expired"]);

export type ProviderAuthType = "oauth2" | "api_key" | "custom_credential";

export type CustomOAuthClient = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: string[];
  extra?: Record<string, string | string[]>;
  secretExtra?: Record<string, string>;
};

export type ProviderConfigRow = {
  id: string;
  service: string;
  authType: string;
  slug: string;
  oauthSource: "system" | "custom" | null;
};

/** An opaque, deterministic OOMOL identifier. Only the authenticated backend supplies the organization. */
export function organizationOAuthConfigSlug(organizationId: string, service: string): string {
  return `waka-team-${createHash("sha256").update(JSON.stringify([organizationId, service])).digest("hex").slice(0, 40)}`;
}

export function findOrganizationOAuthConfig(rows: ProviderConfigRow[], organizationId: string, service: string): ProviderConfigRow | null {
  const slug = organizationOAuthConfigSlug(organizationId, service);
  return rows.find((row) => row.slug === slug && row.service === service && row.authType === "oauth2" && row.oauthSource === "custom") ?? null;
}

export type OomolProjectConfig = {
  baseUrl: string;
  /** SaaS project key for connecting, disconnecting and executing actions. */
  projectApiKey: string;
  projectId: string;
  /** Team key used only by the provider configuration management routes. */
  teamApiKey: string;
  /** Team that owns the OOMOL project. If empty, use the personal API key's default team. */
  organizationName?: string;
  fetchImpl?: typeof fetch;
};

export type ProjectCallOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
};

export type ConnectionExpect = {
  id?: string;
  userId?: string;
  providerConfigId?: string;
  projectId?: string;
};

export type SaasConnectionRequest = {
  id: string;
  status: "initiated" | "connected" | "failed" | "expired";
  projectId: string;
  providerConfigId: string;
  externalUserId: string;
  authorizationUrl: string;
  connectedAccountId: string | null;
  /** Pass through accountLabel when supplied by SaaS. Otherwise return null. */
  accountLabel: string | null;
};

export type SaasConnectedAccount = {
  id: string;
  projectId: string;
  providerConfigId: string;
  externalUserId: string;
  /** Pass through accountLabel when supplied by SaaS. Otherwise return null. */
  accountLabel: string | null;
};

/** waka-{service}-{authType}, one per service and auth type. */
export function providerConfigSlug(service: string, authType: ProviderAuthType): string {
  return `waka-${service}-${authType}`;
}

const subscriptions = "/v1/saas/trigger-subscriptions";
const triggerTypes = "/v1/saas/trigger-types";

function triggerDefinition(value: unknown) {
  const row = asRecord(value);
  const id = asString(row?.id);
  const configSchema = asRecord(row?.configSchema);
  if (!id || !configSchema || (row?.type !== "poll" && row?.type !== "push")) {
    throw new OomolConnectorError(502, "invalid_response", "Invalid trigger definition.");
  }
  return {
    id, type: row.type, configSchema, eventSchema: asRecord(row.eventSchema) ?? null, description: asString(row.description) ?? id,
    defaultIntervalSeconds: typeof row.defaultIntervalSeconds === "number" ? row.defaultIntervalSeconds : null,
    minIntervalSeconds: typeof row.minIntervalSeconds === "number" ? row.minIntervalSeconds : null,
  };
}

export class OomolProjectClient {
  readonly projectId: string;
  private readonly baseUrl: string;
  private readonly projectApiKey: string;
  private readonly teamApiKey: string;
  private readonly organizationName?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly submittedSecrets: string[] = [];

  constructor(config: OomolProjectConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.projectApiKey = config.projectApiKey;
    this.projectId = config.projectId;
    this.teamApiKey = config.teamApiKey;
    this.organizationName = config.organizationName?.trim() || undefined;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async listTriggerTypes(service?: string, options?: ProjectCallOptions) {
    const path = service ? triggerTypes + "?service=" + encodeURIComponent(service) : triggerTypes;
    const { data } = await this.send(path, { method: "GET", key: this.projectApiKey }, options);
    if (!Array.isArray(data)) throw new OomolConnectorError(502, "invalid_response", "Trigger catalog unavailable.");
    return data.map(triggerDefinition);
  }

  async getTriggerType(id: string, options?: ProjectCallOptions) {
    const { data } = await this.send(triggerTypes + "/" + encodeURIComponent(id), { method: "GET", key: this.projectApiKey }, options);
    const result = triggerDefinition(data);
    if (result.id !== id) throw new OomolConnectorError(502, "identity_mismatch", "Trigger does not match.");
    return result;
  }

  async createTriggerSubscription(body: {
    userId: string; connectedAccountId: string; triggerId: string; config: Record<string, unknown>;
  }, idempotencyKey: string, options?: ProjectCallOptions) {
    const { data } = await this.send(subscriptions, { method: "POST", key: this.projectApiKey, body, idempotencyKey }, options);
    const id = asString(asRecord(data)?.id);
    if (!id) throw new OomolConnectorError(502, "invalid_response", "Missing subscription ID.");
    return { id };
  }

  async getTriggerSubscription(id: string, options?: ProjectCallOptions) {
    const { data } = await this.send(subscriptions + "/" + encodeURIComponent(id), { method: "GET", key: this.projectApiKey }, options);
    const row = asRecord(data);
    if (!row || row.id !== id) throw new OomolConnectorError(502, "identity_mismatch", "Subscription does not match.");
    const safe = (value: unknown) => typeof value === "string" ? scrubSecrets(value, this.knownSecrets()).slice(0, 500) : null;
    return {
      status: safe(row.status), pauseReason: safe(row.pauseReason), lastError: safe(asRecord(row.lastError)?.message ?? row.lastError),
      initialized: typeof row.initialized === "boolean" ? row.initialized : null,
    };
  }

  async setTriggerSubscriptionStatus(id: string, status: "paused" | "active", options?: ProjectCallOptions) {
    await this.send(subscriptions + "/" + encodeURIComponent(id), { method: "PATCH", key: this.projectApiKey, body: { status } }, options);
  }

  async deleteTriggerSubscription(id: string, options?: ProjectCallOptions) {
    try {
      await this.send(subscriptions + "/" + encodeURIComponent(id), { method: "DELETE", key: this.projectApiKey }, options);
    } catch (error) {
      if (!(error instanceof OomolConnectorError && error.upstreamStatus === 404)) throw error;
    }
  }

  /** Reuse only Waka's shared config slug. Other configs can belong to individual organizations. */
  async ensureProviderConfig(
    input: { service: string; authType: ProviderAuthType },
    options?: ProjectCallOptions,
  ): Promise<{ id: string }> {
    const slug = providerConfigSlug(input.service, input.authType);
    const existing = await this.listProviderConfigs(options);
    const found = pickConfig(existing, input.service, input.authType, slug);
    if (found) return { id: found };
    try {
      const created = await this.createProviderConfig(input, slug, options);
      return { id: created };
    } catch (error) {
      const again = await this.listProviderConfigs(options).catch(() => null);
      const reused = again ? pickConfig(again, input.service, input.authType, slug) : null;
      if (reused) return { id: reused };
      throw error;
    }
  }

  /** `extra` carries values for the provider's connect-only fields for this sign-in only. */
  async link(
    input: { providerConfigId: string; userId: string; returnUri: string; extra?: Record<string, string | string[]> },
    options?: ProjectCallOptions,
  ): Promise<SaasConnectionRequest> {
    const payload = await this.send(
      "/v1/saas/connected-accounts/link",
      {
        method: "POST",
        body: {
          providerConfigId: input.providerConfigId,
          userId: input.userId,
          returnUri: input.returnUri,
          ...(input.extra && Object.keys(input.extra).length ? { extra: input.extra } : {}),
        },
        key: this.projectApiKey,
      },
      options,
    );
    const request = parseConnectionRequest(payload, {
      userId: input.userId,
      providerConfigId: input.providerConfigId,
      projectId: this.projectId,
    });
    if (request.status !== "initiated" || request.connectedAccountId !== null) {
      throw new OomolConnectorError(409, "identity_mismatch", "Connection request did not start.");
    }
    return request;
  }

  /** Creates an immutable app configuration; callers persist its organization binding. */
  async createCustomOAuthConfig(
    input: { service: string; slug: string; client: CustomOAuthClient },
    options?: ProjectCallOptions,
  ): Promise<{ id: string }> {
    const { extra, secretExtra, ...client } = input.client;
    // A provider can declare a password input in extra as well.
    const secrets = [
      client.clientId, client.clientSecret,
      ...Object.values(secretExtra ?? {}),
      ...Object.values(extra ?? {}).filter((value) => typeof value === "string"),
    ];
    this.noteSecrets(secrets);
    const payload = await this.send(
      `/v1/saas/projects/${encodeURIComponent(this.projectId)}/provider-configs`,
      {
        method: "POST",
        key: this.teamApiKey,
        organizationName: this.organizationName,
        body: {
          service: input.service,
          slug: input.slug,
          displayName: `Waka ${input.service}`,
          authType: "oauth2",
          oauth: {
            clientConfigSource: "custom",
            ...client,
            ...(extra && Object.keys(extra).length ? { extra } : {}),
            ...(secretExtra && Object.keys(secretExtra).length ? { secretExtra } : {}),
          },
        },
      },
      options,
      secrets,
    );
    const data = asRecord(payload.data);
    const id = data ? asString(data.id) : null;
    if (!id || data?.service !== input.service || data?.authType !== "oauth2" || data?.slug !== input.slug || (data.projectId !== undefined && data.projectId !== this.projectId)) {
      throw new OomolConnectorError(502, "invalid_response", "OAuth configuration was not created.");
    }
    return { id };
  }

  /** A configuration that is already gone counts as removed, so a retried or concurrent removal succeeds. */
  async deleteProviderConfig(id: string, options?: ProjectCallOptions): Promise<void> {
    try {
      await this.send(
        `/v1/saas/projects/${encodeURIComponent(this.projectId)}/provider-configs/${encodeURIComponent(id)}`,
        { method: "DELETE", key: this.teamApiKey, organizationName: this.organizationName },
        options,
      );
    } catch (error) {
      if (error instanceof OomolConnectorError && error.status === 404) return;
      throw error;
    }
  }

  async getConnectionRequest(id: string, expected: ConnectionExpect, options?: ProjectCallOptions): Promise<SaasConnectionRequest> {
    const payload = await this.send(
      `/v1/saas/connection-requests/${encodeURIComponent(id)}`,
      { method: "GET", key: this.projectApiKey },
      options,
    );
    return parseConnectionRequest(payload, { ...expected, id, projectId: expected.projectId ?? this.projectId });
  }

  async connectApiKey(
    input: { providerConfigId: string; userId: string; apiKey: string; extra?: Record<string, string> },
    options?: ProjectCallOptions,
  ): Promise<SaasConnectedAccount> {
    this.noteSecrets([input.apiKey, ...Object.values(input.extra ?? {})]);
    const body: Record<string, unknown> = {
      providerConfigId: input.providerConfigId,
      userId: input.userId,
      apiKey: input.apiKey,
    };
    if (input.extra && Object.keys(input.extra).length > 0) body.extra = input.extra;
    const payload = await this.send(
      "/v1/saas/connected-accounts/api-key",
      { method: "POST", body, key: this.projectApiKey },
      options,
      [input.apiKey, ...Object.values(input.extra ?? {})],
    );
    return parseConnectedAccount(payload, {
      userId: input.userId,
      providerConfigId: input.providerConfigId,
      projectId: this.projectId,
    });
  }

  async connectCustomCredential(
    input: { providerConfigId: string; userId: string; values: Record<string, string> },
    options?: ProjectCallOptions,
  ): Promise<SaasConnectedAccount> {
    const secrets = Object.values(input.values);
    this.noteSecrets(secrets);
    const payload = await this.send(
      "/v1/saas/connected-accounts/custom-credential",
      {
        method: "POST",
        body: {
          providerConfigId: input.providerConfigId,
          userId: input.userId,
          values: input.values,
        },
        key: this.projectApiKey,
      },
      options,
      secrets,
    );
    return parseConnectedAccount(payload, {
      userId: input.userId,
      providerConfigId: input.providerConfigId,
      projectId: this.projectId,
    });
  }

  async disconnect(
    input: { userId: string; providerConfigId: string; connectedAccountId: string },
    options?: ProjectCallOptions,
  ): Promise<void> {
    const params = new URLSearchParams({
      providerConfigId: input.providerConfigId,
      userId: input.userId,
    });
    const payload = await this.send(
      `/v1/saas/connected-accounts/${encodeURIComponent(input.connectedAccountId)}?${params.toString()}`,
      { method: "DELETE", key: this.projectApiKey },
      options,
    );
    const data = asRecord(payload.data) ?? payload;
    if (data.deleted !== true || data.connectedAccountId !== input.connectedAccountId) {
      throw new OomolConnectorError(502, "invalid_response", "Disconnect did not confirm the account.");
    }
  }

  async execute(
    input: {
      actionId: string;
      userId: string;
      providerConfigId: string;
      connectedAccountId: string;
      input: Record<string, unknown>;
    },
    options?: ProjectCallOptions,
  ): Promise<unknown> {
    const payload = await this.send(
      `/v1/saas/actions/${encodeURIComponent(input.actionId)}`,
      {
        method: "POST",
        body: {
          providerConfigId: input.providerConfigId,
          userId: input.userId,
          connectedAccountId: input.connectedAccountId,
          input: input.input,
        },
        key: this.projectApiKey,
        action: true,
      },
      options,
    );
    const data = asRecord(payload.data);
    if (data && "output" in data) return data.output;
    return payload.data ?? null;
  }

  async listProviderConfigs(options?: ProjectCallOptions): Promise<ProviderConfigRow[]> {
    const payload = await this.send(
      `/v1/saas/projects/${encodeURIComponent(this.projectId)}/provider-configs`,
      { method: "GET", key: this.teamApiKey, organizationName: this.organizationName },
      options,
    );
    if (!Array.isArray(payload.data)) {
      throw new OomolConnectorError(502, "invalid_response", "Provider configs were not returned.");
    }
    return payload.data.flatMap((item) => {
      const row = asRecord(item);
      const id = row ? asString(row.id) : null;
      const service = row ? asString(row.service) : null;
      const authType = row ? asString(row.authType) : null;
      const slug = row ? asString(row.slug) : null;
      if (!id || !service || !authType || !slug) return [];
      const source = asRecord(row?.oauthConfig)?.clientConfigSource;
      return [{ id, service, authType, slug, oauthSource: source === "custom" || source === "system" ? source : null }];
    });
  }

  private async createProviderConfig(
    input: { service: string; authType: ProviderAuthType },
    slug: string,
    options?: ProjectCallOptions,
  ): Promise<string> {
    const body: Record<string, unknown> = {
      service: input.service,
      slug,
      displayName: `Waka ${input.service}`,
      authType: input.authType,
    };
    if (input.authType === "oauth2") body.oauth = { clientConfigSource: "system" };
    const payload = await this.send(
      `/v1/saas/projects/${encodeURIComponent(this.projectId)}/provider-configs`,
      { method: "POST", body, key: this.teamApiKey, organizationName: this.organizationName },
      options,
    );
    const data = asRecord(payload.data);
    const id = data ? asString(data.id) : null;
    if (!id || data?.service !== input.service || data?.authType !== input.authType) {
      throw new OomolConnectorError(502, "invalid_response", "Provider config was not created.");
    }
    return id;
  }

  private async send(
    path: string,
    init: { method: string; body?: unknown; key: string; organizationName?: string; action?: boolean; idempotencyKey?: string },
    options?: ProjectCallOptions,
    extraSecrets: readonly string[] = [],
  ): Promise<Record<string, unknown>> {
    const secrets = this.knownSecrets(extraSecrets);
    const headers = new Headers();
    headers.set("authorization", `Bearer ${init.key}`);
    if (init.idempotencyKey) headers.set("Idempotency-Key", init.idempotencyKey);
    if (init.organizationName) headers.set("x-oo-organization-name", init.organizationName);
    headers.set("accept", "application/json");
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
      if (payload.success === false || response.status < 200 || response.status >= 300) {
        const code = asString(payload.errorCode) ?? "request_failed";
        const message = asString(payload.errorMessage) ?? asString(payload.message) ?? "Connector request failed.";
        const detail = init.action && response.status >= 400 && response.status < 500 && response.status !== 408
          ? actionErrorDetail(payload, secrets) : undefined;
        throw new OomolConnectorError(response.status, redactedErrorCode(code, secrets), scrubSecrets(message, secrets), detail);
      }
      return payload;
    } catch (error) {
      if (error instanceof OomolConnectorError) throw error;
      if (deadline.signal.aborted) throw new OomolConnectorError(504, "timeout", "Connector request timed out.");
      const message = error instanceof Error ? error.message : "Connector request failed.";
      throw new OomolConnectorError(502, "network", scrubSecrets(message, secrets));
    } finally {
      deadline.cancel();
    }
  }

  private noteSecrets(secrets: readonly string[]): void {
    for (const secret of secrets) {
      if (secret.length > 0 && !this.submittedSecrets.includes(secret)) this.submittedSecrets.push(secret);
    }
  }

  private knownSecrets(extra: readonly string[] = []): string[] {
    return [this.projectApiKey, this.teamApiKey, ...this.submittedSecrets, ...extra];
  }
}

export function oomolProjectConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OomolProjectConfig | null {
  const projectApiKey = env.OOMOL_PROJECT_API_KEY?.trim();
  const projectId = env.OOMOL_PROJECT_ID?.trim();
  const teamApiKey = env.OOMOL_PERSONAL_API_KEY?.trim();
  if (!projectApiKey || !projectId || !teamApiKey) return null;
  const baseUrl = (env.OOMOL_CONNECTOR_BASE_URL?.trim() || DEFAULT_OOMOL_CONNECTOR_BASE_URL).replace(/\/+$/, "");
  const organizationName = env.OOMOL_ORGANIZATION_NAME?.trim() || undefined;
  return { baseUrl, projectApiKey, projectId, teamApiKey, organizationName };
}

function pickConfig(rows: ProviderConfigRow[], service: string, authType: string, slug: string): string | null {
  const exact = rows.find((row) => row.slug === slug && row.service === service && row.authType === authType && (authType !== "oauth2" || row.oauthSource === "system"));
  return exact?.id ?? null;
}

function parseConnectionRequest(payload: Record<string, unknown>, expected: ConnectionExpect): SaasConnectionRequest {
  const data = asRecord(payload.data) ?? payload;
  const id = asString(data.id);
  const status = asString(data.status);
  const projectId = asString(data.projectId);
  const providerConfigId = asString(data.providerConfigId);
  const externalUserId = asString(data.externalUserId);
  const authorizationUrl = asString(data.authorizationUrl);
  const connectedAccountId = data.connectedAccountId === null ? null : asString(data.connectedAccountId);
  if (
    !id ||
    !status ||
    !REQUEST_STATUSES.has(status) ||
    !projectId ||
    !providerConfigId ||
    !externalUserId ||
    !authorizationUrl
  ) {
    throw new OomolConnectorError(502, "invalid_response", "Connection request is missing required fields.");
  }
  let url: URL;
  try {
    url = new URL(authorizationUrl);
  } catch {
    throw new OomolConnectorError(502, "invalid_response", "Authorization URL is invalid.");
  }
  if (url.protocol !== "https:") {
    throw new OomolConnectorError(502, "invalid_response", "Authorization URL must use https.");
  }
  if (status === "connected" && !connectedAccountId) {
    throw new OomolConnectorError(502, "invalid_response", "A connected request did not include an account id.");
  }
  if (expected.userId && externalUserId !== expected.userId) {
    throw new OomolConnectorError(409, "identity_mismatch", "Connection request user does not match.");
  }
  if (expected.providerConfigId && providerConfigId !== expected.providerConfigId) {
    throw new OomolConnectorError(409, "identity_mismatch", "Connection request provider config does not match.");
  }
  if (expected.projectId && projectId !== expected.projectId) {
    throw new OomolConnectorError(409, "identity_mismatch", "Connection request project does not match.");
  }
  if (expected.id && id !== expected.id) {
    throw new OomolConnectorError(409, "identity_mismatch", "Connection request id does not match.");
  }
  return {
    id,
    status: status as SaasConnectionRequest["status"],
    projectId,
    providerConfigId,
    externalUserId,
    authorizationUrl,
    connectedAccountId,
    accountLabel: readAccountLabel(data),
  };
}

function parseConnectedAccount(
  payload: Record<string, unknown>,
  expected: { userId: string; providerConfigId: string; projectId: string },
): SaasConnectedAccount {
  const data = asRecord(payload.data) ?? payload;
  const id = asString(data.id) ?? asString(data.connectedAccountId);
  const projectId = asString(data.projectId);
  const providerConfigId = asString(data.providerConfigId);
  const externalUserId = asString(data.externalUserId);
  if (!id || !projectId || !providerConfigId || !externalUserId) {
    throw new OomolConnectorError(502, "invalid_response", "Connected account is missing required fields.");
  }
  if (externalUserId !== expected.userId || providerConfigId !== expected.providerConfigId || projectId !== expected.projectId) {
    throw new OomolConnectorError(409, "identity_mismatch", "Connected account does not match this organization.");
  }
  return { id, projectId, providerConfigId, externalUserId, accountLabel: readAccountLabel(data) };
}

function readAccountLabel(data: Record<string, unknown>): string | null {
  const label = asString(data.accountLabel)?.trim() ?? "";
  if (!label || label.length > 200) return null;
  return label;
}

function redactedErrorCode(code: string, secrets: readonly string[]): string {
  const cleaned = scrubSecrets(code, secrets);
  return cleaned === code ? publicErrorCode(code) : "connector_failed";
}
