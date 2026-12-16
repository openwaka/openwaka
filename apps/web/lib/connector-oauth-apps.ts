import type { CustomOAuthClient, ServiceDetail } from "@waka/connector-client";

import { appClientConfigFields, normalizeOAuthFields, SERVICE_ID_RE } from "./connector-connect-mode";
import { initialOAuthScopes, isOAuthScope, maskedOAuthSecret, OAUTH_SCOPE_LIMIT, readOAuthScopeOptions, validOAuthScopeSelection } from "./connector-oauth-scopes";

const ENV = "WAKA_CONNECTOR_OAUTH_APPS";
const VALUE_MAX = 4096;
const FIELDS = new Set(["clientId", "clientSecret", "scopes", "extra", "secretExtra"]);

/** One entry of WAKA_CONNECTOR_OAUTH_APPS. Only its shape is checked here; the catalog's field and permission rules apply when it is used. */
type ConnectorOAuthApp = {
  clientId: string;
  clientSecret: string;
  scopes?: string[];
  extra?: Record<string, unknown>;
  secretExtra?: Record<string, unknown>;
};

let parsed: { raw: string; apps: ReadonlyMap<string, ConnectorOAuthApp> } | null = null;

/**
 * The OAuth apps this deployment provides, by service ID. Throws on a malformed value; the message names the service and
 * field, never a value, because the setting holds client secrets.
 */
export function readConnectorOAuthApps(env: Record<string, string | undefined> = process.env): ReadonlyMap<string, ConnectorOAuthApp> {
  const raw = env[ENV]?.trim() ?? "";
  if (!raw) return new Map();
  if (parsed?.raw === raw) return parsed.apps;
  let value: unknown;
  // JSON.parse quotes the input around a syntax error, so its message is not passed on.
  try { value = JSON.parse(raw); } catch { throw invalid("is not valid JSON"); }
  if (!isRecord(value)) throw invalid("must be a JSON object keyed by service ID");
  const apps = new Map<string, ConnectorOAuthApp>();
  for (const [service, entry] of Object.entries(value)) apps.set(service, readApp(service, entry));
  parsed = { raw, apps };
  return apps;
}

export function validateConnectorOAuthApps(env: Record<string, string | undefined> = process.env) {
  readConnectorOAuthApps(env);
}

/**
 * The deployment's app for a service as a provider client without its redirect URI, or null when there is none or the
 * catalog rejects it with the same field and permission checks a team's own app must pass. Without `scopes`, it requests
 * the permissions the catalog selects by default.
 */
export function deploymentOAuthApp(detail: ServiceDetail, env: Record<string, string | undefined> = process.env): Omit<CustomOAuthClient, "redirectUri"> | null {
  const app = readConnectorOAuthApps(env).get(detail.service);
  const fields = app ? appClientConfigFields(detail) : null;
  if (!app || !fields) return null;
  const values = normalizeOAuthFields(fields, { extra: app.extra, secretExtra: app.secretExtra });
  const options = readOAuthScopeOptions(detail.oauthClientConfig);
  const scopes = app.scopes ?? initialOAuthScopes(options);
  if (!values.ok || !validOAuthScopeSelection(options, scopes)) return null;
  return { clientId: app.clientId, clientSecret: app.clientSecret, ...(scopes.length ? { scopes } : {}), ...values.values };
}

function readApp(service: string, entry: unknown): ConnectorOAuthApp {
  const name = JSON.stringify(service.slice(0, 64));
  if (!SERVICE_ID_RE.test(service)) throw invalid(`has key ${name}, which is not a service ID (lowercase letters, digits and underscores)`);
  if (!isRecord(entry)) throw invalid(`${name} must be an object with clientId and clientSecret`);
  const unknown = Object.keys(entry).find((key) => !FIELDS.has(key));
  if (unknown !== undefined) throw invalid(`${name} has unknown field ${JSON.stringify(unknown.slice(0, 64))}; use clientId, clientSecret, scopes, extra and secretExtra`);
  const clientId = text(entry.clientId);
  const clientSecret = text(entry.clientSecret);
  if (!clientId) throw invalid(`${name}.clientId must be a non-empty string of at most ${VALUE_MAX} characters`);
  if (!clientSecret) throw invalid(`${name}.clientSecret must be a non-empty string of at most ${VALUE_MAX} characters`);
  if (maskedOAuthSecret(clientSecret)) throw invalid(`${name}.clientSecret looks masked; copy the full secret from the provider's console`);
  const app: ConnectorOAuthApp = { clientId, clientSecret };
  if (entry.scopes !== undefined) {
    const scopes = entry.scopes;
    if (!Array.isArray(scopes) || scopes.length > OAUTH_SCOPE_LIMIT || !scopes.every(isOAuthScope)) {
      throw invalid(`${name}.scopes must be an array of at most ${OAUTH_SCOPE_LIMIT} permission names without spaces`);
    }
    app.scopes = [...new Set(scopes)];
  }
  for (const location of ["extra", "secretExtra"] as const) {
    const values = entry[location];
    if (values === undefined) continue;
    const allowed = (value: unknown) => typeof value === "string" || (location === "extra" && Array.isArray(value) && value.every((item) => typeof item === "string"));
    if (!isRecord(values) || !Object.values(values).every(allowed)) {
      throw invalid(`${name}.${location} must be an object of ${location === "extra" ? "strings or string arrays" : "strings"}`);
    }
    app[location] = values;
  }
  return app;
}

function text(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length <= VALUE_MAX ? trimmed : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function invalid(problem: string): Error {
  return new Error(`${ENV} ${problem}. See docs/integrations.md#apps-provided-by-the-deployment.`);
}
