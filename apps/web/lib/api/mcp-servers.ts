import { captureProductEvent } from "../analytics/product-server";
import {
  createMcpServer,
  deleteMcpServer,
  listMcpServers,
  normalizeMcpServerName,
  openMcpHeaders,
  openMcpOAuth,
  readMcpServer,
  sealMcpHeaders,
  sealMcpOAuth,
  updateMcpServer,
  type McpServerRecord,
} from "@waka/db";
import { mcpAllowPrivateNetwork, normalizeMcpHeaders, probeMcpServer, validateMcpUrl } from "@waka/connector-client/mcp";
import { McpOAuthError, readMcpOAuthState, type McpOAuthState } from "@waka/connector-client/mcp-oauth";

import { captureConversion } from "../analytics/server";
import { isSlackExternalPermissionsEnabled } from "../feature-flags";
import { mcpDeclaredIcon, mcpFaviconUrls } from "../mcp-icon";
import { mcpOAuthToken } from "./mcp-oauth";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

/**
 * Page API for custom team MCP. Members can view the list and test saved servers; only admins can add, edit, disable, delete, or test a new URL.
 * Credentials are write-only: the browser receives only the auth type and header names, never values.
 * OAuth servers store a grant instead of headers (mcp-oauth.ts); the browser only learns whether the server is authorized.
 */

const TEST_TIMEOUT_MS = 15_000;

export type McpAuthType = "none" | "bearer" | "headers" | "oauth";

export type McpServerView = {
  id: string;
  name: string;
  /** The full URL for admins; only its origin for members, since URLs can carry keys. */
  url: string;
  enabled: boolean;
  allowExternalChannels: boolean;
  /** authorized is set for OAuth servers only. */
  auth: { type: McpAuthType; headerNames: string[]; authorized?: boolean };
  /** Favicon URLs to try in order (lib/mcp-icon.ts); empty when there is none to try. */
  icons: string[];
  addedBy: { name: string; email: string; image: string | null } | null;
  addedAt: string;
};

type McpApiError =
  | "forbidden_role"
  | "invalid_input"
  | "invalid_name"
  | "invalid_url"
  | "blocked_address"
  | "invalid_auth"
  | "auth_required"
  | "name_taken"
  | "not_found"
  | "secret_unavailable";

type Failure = { ok: false; status: number; error: McpApiError };

export async function listMcpServerViews(actor: OrgActor): Promise<{ canManage: boolean; externalPermissionsEnabled: boolean; servers: McpServerView[] }> {
  const [rows, externalPermissionsEnabled] = await Promise.all([
    listMcpServers(actor.organizationId),
    isSlackExternalPermissionsEnabled({ team: { id: actor.organizationId } }),
  ]);
  const canManage = isOrgAdminRole(actor.role);
  return { canManage, externalPermissionsEnabled, servers: rows.map((row) => view(row, canManage)) };
}

/** Add a server. Admins only. */
export async function addMcpServer(actor: OrgActor, body: unknown): Promise<{ ok: true; server: McpServerView } | Failure> {
  if (!isOrgAdminRole(actor.role)) return fail(403, "forbidden_role");
  const fields = record(body);
  if (!fields) return fail(400, "invalid_input");
  const name = normalizeMcpServerName(fields.name);
  if (!name) return fail(400, "invalid_name");
  const url = checkUrl(fields.url);
  if (!url.ok) return url;
  if ("allowExternalChannels" in fields && typeof fields.allowExternalChannels !== "boolean") return fail(400, "invalid_input");
  const credentials = sealCredentials(fields.auth ?? { type: "none" });
  if (!credentials.ok) return credentials;
  if (!credentials.oauthCiphertext) captureProductEvent("waka_connection_started", { userId: actor.userId, orgId: actor.organizationId }, {
    kind: "connector", provider_class: "custom_mcp", method: credentials.headersCiphertext ? "headers" : "none", scope: "team", entry_point: "console",
  });
  const created = await createMcpServer({
    organizationId: actor.organizationId,
    createdByUserId: actor.userId,
    name,
    url: url.url,
    ...(typeof fields.allowExternalChannels === "boolean" ? { allowExternalChannels: fields.allowExternalChannels } : {}),
    headersCiphertext: credentials.headersCiphertext,
    oauthCiphertext: credentials.oauthCiphertext,
  });
  if (!created.ok) {
    captureProductEvent("waka_connection_failed", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "custom_mcp", phase: "submit", reason: "conflict",
    });
    return fail(409, "name_taken");
  }
  // Analytics never gets the server's own name or URL. An OAuth server counts once an admin authorizes it (completeMcpOAuth).
  if (!credentials.oauthCiphertext) {
    captureConversion("waka_connector_connected", actor.userId, undefined, {
      org_id: actor.organizationId, connector: "custom_mcp", auth: credentials.headersCiphertext ? "headers" : "none", scope: "team", reconnect: false,
    });
  }
  return readView(actor, created.id);
}

/** Update only supplied fields. Omitted auth preserves existing credentials; supplied auth replaces them entirely (values must be entered again). */
export async function editMcpServer(actor: OrgActor, id: string, body: unknown): Promise<{ ok: true; server: McpServerView } | Failure> {
  if (!isOrgAdminRole(actor.role)) return fail(403, "forbidden_role");
  const fields = record(body);
  if (!fields) return fail(400, "invalid_input");
  const patch: {
    name?: string;
    url?: string;
    enabled?: boolean;
    allowExternalChannels?: boolean;
    headersCiphertext?: string | null;
    oauthCiphertext?: string | null;
  } = {};
  if ("name" in fields) {
    const name = normalizeMcpServerName(fields.name);
    if (!name) return fail(400, "invalid_name");
    patch.name = name;
  }
  if ("url" in fields) {
    const url = checkUrl(fields.url);
    if (!url.ok) return url;
    patch.url = url.url;
    // Reusing saved credentials after changing the hostname could send another admin's token to a new address; require auth again.
    // An OAuth grant belongs to one server URL, so any URL change drops it and the server needs authorizing again.
    if (!("auth" in fields)) {
      const stored = await readMcpServer(actor.organizationId, id);
      if (!stored) return fail(404, "not_found");
      if (stored.headersCiphertext && originOf(stored.url) !== originOf(url.url)) return fail(400, "auth_required");
      if (stored.oauthCiphertext && stored.url !== url.url) {
        const sealed = sealOAuth({});
        if (!sealed.ok) return sealed;
        patch.oauthCiphertext = sealed.ciphertext;
      }
    }
  }
  if ("enabled" in fields) {
    if (typeof fields.enabled !== "boolean") return fail(400, "invalid_input");
    patch.enabled = fields.enabled;
  }
  if ("allowExternalChannels" in fields) {
    if (typeof fields.allowExternalChannels !== "boolean") return fail(400, "invalid_input");
    patch.allowExternalChannels = fields.allowExternalChannels;
  }
  if ("auth" in fields) {
    const credentials = sealCredentials(fields.auth);
    if (!credentials.ok) return credentials;
    patch.headersCiphertext = credentials.headersCiphertext;
    patch.oauthCiphertext = credentials.oauthCiphertext;
  }
  if (Object.keys(patch).length === 0) return fail(400, "invalid_input");
  const updated = await updateMcpServer(actor.organizationId, id, patch);
  if (!updated.ok) return updated.error === "name_taken" ? fail(409, "name_taken") : fail(404, "not_found");
  if (patch.allowExternalChannels !== undefined) captureProductEvent("waka_connection_scope_changed", { userId: actor.userId, orgId: actor.organizationId }, {
    kind: "custom_mcp", scope: "team", external_access: patch.allowExternalChannels,
  });
  return readView(actor, id);
}

export async function removeMcpServer(actor: OrgActor, id: string): Promise<{ ok: true } | Failure> {
  if (!isOrgAdminRole(actor.role)) return fail(403, "forbidden_role");
  if (!await deleteMcpServer(actor.organizationId, id)) return fail(404, "not_found");
  captureConversion("waka_connector_disconnected", actor.userId, undefined, { org_id: actor.organizationId, connector: "custom_mcp" });
  return { ok: true };
}

export type McpTestResult =
  /** server.icon is the icon the server declares, when Waka will show it (lib/mcp-icon.ts). */
  | { ok: true; server: { name: string; version: string; icon?: string } | null; tools: Array<{ name: string; description?: string }> }
  | { ok: false; error: string; status?: number; detail?: string };

/**
 * Test connection: handshake and list tools. With id, test a saved server (members may test too); with url or auth, admins can test new values before saving.
 * With id and no auth, reuse saved credentials (so edits that only change the URL can also be tested).
 */
export async function testMcpServer(actor: OrgActor, body: unknown): Promise<{ ok: true; result: McpTestResult } | Failure> {
  const fields = record(body);
  if (!fields) return fail(400, "invalid_input");
  const id = typeof fields.id === "string" && fields.id ? fields.id : null;
  const overrides = "url" in fields || "auth" in fields;
  if (overrides && !isOrgAdminRole(actor.role)) return fail(403, "forbidden_role");
  const stored = id ? await readMcpServer(actor.organizationId, id) : null;
  if (id && !stored) return fail(404, "not_found");
  if (!stored && !overrides) return fail(400, "invalid_input");
  const url = checkUrl("url" in fields ? fields.url : stored?.url);
  if (!url.ok) return url;
  if (record(fields.auth)?.type === "oauth") return fail(400, "invalid_auth");
  function tested(result: McpTestResult, authMethod: McpAuthType) {
    if (fields?.manual === true) captureProductEvent("waka_connection_test_finished", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "custom_mcp", auth_method: authMethod, outcome: result.ok ? "success" : "failed",
      ...(!result.ok && { reason: ["unauthorized", "not_authorized"].includes(result.error) ? "authentication" : "other" }),
    });
    return { ok: true as const, result };
  }
  if (stored?.oauthCiphertext && !("auth" in fields)) {
    // OAuth servers are tested with their grant, which only exists for the saved URL.
    if (url.url !== stored.url) return tested({ ok: false, error: "not_authorized" }, "oauth");
    return tested(await probeOAuth(actor, stored.id, url.url), "oauth");
  }
  let headers: Record<string, string> | null;
  if ("auth" in fields) {
    headers = authHeaders(fields.auth);
    if (!headers) return fail(400, "invalid_auth");
  } else {
    if (stored?.headersCiphertext && originOf(stored.url) !== originOf(url.url)) return fail(400, "auth_required");
    try {
      headers = openMcpHeaders(stored?.headersCiphertext ?? null);
    } catch {
      return fail(500, "secret_unavailable");
    }
  }
  return tested(await probe(actor, url.url, headers), authSummary(headers).type);
}

async function probe(actor: OrgActor, url: string, headers: Record<string, string>): Promise<McpTestResult> {
  const probed = await probeMcpServer(
    { url, headers },
    { timeoutMs: TEST_TIMEOUT_MS, signal: AbortSignal.timeout(TEST_TIMEOUT_MS * 2), allowPrivateNetwork: mcpAllowPrivateNetwork() },
  );
  if (!probed.ok) {
    // Server details are admin-only: members can test saved servers, but details may contain content echoed by the server.
    if (isOrgAdminRole(actor.role)) return probed;
    return { ok: false, error: probed.error, ...(probed.status !== undefined ? { status: probed.status } : {}) };
  }
  const icon = mcpDeclaredIcon(url, probed.server?.icons);
  return {
    ok: true,
    server: probed.server ? { name: probed.server.name, version: probed.server.version, ...(icon ? { icon } : {}) } : null,
    tools: probed.tools.map((tool) => ({ name: tool.name, ...(tool.description ? { description: tool.description.slice(0, 300) } : {}) })),
  };
}

/** Test a saved OAuth server with a usable access token; if the server refuses it, refresh once and test again. */
async function probeOAuth(actor: OrgActor, id: string, url: string): Promise<McpTestResult> {
  try {
    const token = await mcpOAuthToken(actor.organizationId, id);
    const first = await probe(actor, url, { Authorization: `Bearer ${token}` });
    if (first.ok || first.error !== "unauthorized") return first;
    const fresh = await mcpOAuthToken(actor.organizationId, id, token);
    return fresh === token ? first : await probe(actor, url, { Authorization: `Bearer ${fresh}` });
  } catch (error) {
    if (error instanceof McpOAuthError) return { ok: false, error: error.code === "not_authorized" ? "not_authorized" : `oauth_${error.code}` };
    return { ok: false, error: "secret_unavailable" };
  }
}

/**
 * Authentication submitted by the page:
 * - `{ type: "none" }`
 * - `{ type: "bearer", token }` → Authorization: Bearer token
 * - `{ type: "headers", headers: [{ name, value }] }`; API keys go here (for example, X-API-Key)
 */
export function authHeaders(raw: unknown): Record<string, string> | null {
  const auth = record(raw);
  if (!auth) return null;
  if (auth.type === "none") return {};
  if (auth.type === "bearer") {
    const token = typeof auth.token === "string" ? auth.token.trim().replace(/^bearer\s+/i, "") : "";
    if (!token) return null;
    return normalizeMcpHeaders({ Authorization: `Bearer ${token}` });
  }
  if (auth.type === "headers") {
    if (!Array.isArray(auth.headers) || auth.headers.length === 0) return null;
    const map: Record<string, unknown> = {};
    for (const item of auth.headers) {
      const entry = record(item);
      if (!entry || typeof entry.name !== "string") return null;
      const name = entry.name.trim();
      if (name in map) return null;
      map[name] = entry.value;
    }
    return normalizeMcpHeaders(map);
  }
  return null;
}

/**
 * OAuth submitted by the page: `{ type: "oauth" }`. Returns the starting state (nothing authorized yet), or null. Waka registers itself
 * with the authorization server when authorizing; servers that need a client registered by hand are not supported.
 */
function oauthStart(raw: unknown): McpOAuthState | null {
  return record(raw)?.type === "oauth" ? {} : null;
}

/** Infer the page auth type from stored headers: only a single Bearer Authorization header counts as bearer. */
export function authSummary(headers: Readonly<Record<string, string>>): { type: McpAuthType; headerNames: string[] } {
  const names = Object.keys(headers);
  if (names.length === 0) return { type: "none", headerNames: [] };
  if (names.length === 1 && names[0]!.toLowerCase() === "authorization" && /^bearer\s+\S/i.test(headers[names[0]!]!)) {
    return { type: "bearer", headerNames: names };
  }
  return { type: "headers", headerNames: names };
}

function view(row: McpServerRecord, canManage: boolean): McpServerView {
  let auth: McpServerView["auth"];
  if (row.oauthCiphertext) {
    const state = readOAuth(row.oauthCiphertext);
    auth = { type: "oauth", headerNames: [], authorized: Boolean(state?.grant) };
  } else {
    try {
      auth = authSummary(openMcpHeaders(row.headersCiphertext));
    } catch {
      auth = { type: "headers", headerNames: [] };
    }
  }
  return {
    id: row.id,
    name: row.name,
    // URLs can carry keys, in the query (Amap) or the path (Zapier). Only admins, who enter and edit them, get the full URL.
    url: canManage ? row.url : originOf(row.url),
    enabled: row.enabled,
    allowExternalChannels: row.allowExternalChannels,
    auth,
    icons: mcpFaviconUrls(row.url),
    addedBy: row.createdBy ? { name: row.createdBy.name, email: row.createdBy.email, image: row.createdBy.image } : null,
    addedAt: row.createdAt.toISOString(),
  };
}

async function readView(actor: OrgActor, id: string): Promise<{ ok: true; server: McpServerView } | Failure> {
  const row = await readMcpServer(actor.organizationId, id);
  return row ? { ok: true, server: view(row, isOrgAdminRole(actor.role)) } : fail(404, "not_found");
}

function checkUrl(raw: unknown): { ok: true; url: string } | Failure {
  const checked = validateMcpUrl(raw, { allowPrivateNetwork: mcpAllowPrivateNetwork() });
  return checked.ok ? checked : fail(400, checked.code);
}

function seal(headers: Record<string, string>): { ok: true; ciphertext: string | null } | Failure {
  try {
    return { ok: true, ciphertext: sealMcpHeaders(headers) };
  } catch {
    return fail(500, "secret_unavailable");
  }
}

function sealOAuth(state: McpOAuthState): { ok: true; ciphertext: string } | Failure {
  try {
    return { ok: true, ciphertext: sealMcpOAuth(state) };
  } catch {
    return fail(500, "secret_unavailable");
  }
}

/** One credential column per server: static headers, or a fresh OAuth grant waiting for authorization. */
function sealCredentials(raw: unknown): { ok: true; headersCiphertext: string | null; oauthCiphertext: string | null } | Failure {
  if (record(raw)?.type === "oauth") {
    const start = oauthStart(raw);
    if (!start) return fail(400, "invalid_auth");
    const sealed = sealOAuth(start);
    return sealed.ok ? { ok: true, headersCiphertext: null, oauthCiphertext: sealed.ciphertext } : sealed;
  }
  const headers = authHeaders(raw);
  if (!headers) return fail(400, "invalid_auth");
  const sealed = seal(headers);
  return sealed.ok ? { ok: true, headersCiphertext: sealed.ciphertext, oauthCiphertext: null } : sealed;
}

function readOAuth(ciphertext: string): McpOAuthState | null {
  try {
    return readMcpOAuthState(openMcpOAuth(ciphertext));
  } catch {
    return null;
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function fail(status: number, error: McpApiError): Failure {
  return { ok: false, status, error };
}
