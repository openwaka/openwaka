import { captureProductEvent } from "../analytics/product-server";
import {
  createMcpServer,
  deleteMcpServerForActor,
  listMcpServers,
  memberPhotoUrl,
  normalizeMcpServerName,
  openMcpHeaders,
  readMcpServer,
  sealMcpHeaders,
  sealMcpOAuth,
  toolPolicyStore,
  updateMcpServer,
  type McpServerRecord,
} from "@waka/db";
import { McpClientError, mcpAllowPrivateNetwork, normalizeMcpHeaders, probeMcpServer, validateMcpUrl } from "@waka/connector-client/mcp";
import { McpOAuthError, type McpOAuthState } from "@waka/connector-client/mcp-oauth";

import { captureConversion } from "../analytics/server";
import { externalChannelsOffered } from "../teams-config";
import { mcpDeclaredIcon, mcpFaviconUrls } from "../mcp-icon";
import { mcpReady } from "../mcp-oauth-lock";
import { redactDeep, withMcpServer } from "../mcp-session";
import { defaultMcpToolMode } from "../mcp-tool-policy";
import type { ConnectorTool } from "./connector-tools";
import { mcpOAuthToken } from "./mcp-oauth";
import { resolveActorMember, type OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { pluginUsingName } from "./plugin-service-status";
import { isMemberCustomToolsAllowed } from "./team-settings";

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
  /** The full URL for managers (admins for team servers, owner for personal servers); only its origin for read-only members. */
  url: string;
  scope: "team" | "personal";
  canManage: boolean;
  pausedByAdmin?: boolean;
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
  | "member_custom_tools_disabled"
  | "invalid_input"
  | "invalid_name"
  | "invalid_url"
  | "blocked_address"
  | "invalid_auth"
  | "auth_required"
  | "name_taken"
  | "not_found"
  | "secret_unavailable";

type Failure = { ok: false; status: number; error: McpApiError; pluginName?: string };

async function nameConflict(orgId: string, teamName?: string): Promise<Failure> {
  const pluginName = teamName && await pluginUsingName(orgId, teamName).catch(() => undefined);
  return { ...fail(409, "name_taken"), ...(pluginName && { pluginName }) };
}

export async function listMcpServerViews(actor: OrgActor): Promise<{
  canManage: boolean;
  canAddPersonal: boolean;
  allowMemberCustomTools: boolean;
  externalPermissionsEnabled: boolean;
  servers: McpServerView[];
}> {
  const member = await resolveActorMember(actor);
  const viewerMemberId = member?.id;
  const isAdmin = isOrgAdminRole(member?.role ?? actor.role);
  const [rows, externalPermissionsEnabled, allowMemberCustomTools] = await Promise.all([
    listMcpServers(actor.organizationId, viewerMemberId ? { viewerMemberId } : undefined),
    externalChannelsOffered(actor.organizationId),
    isMemberCustomToolsAllowed(actor.organizationId),
  ]);
  return {
    canManage: isAdmin,
    canAddPersonal: allowMemberCustomTools,
    allowMemberCustomTools,
    externalPermissionsEnabled,
    servers: rows.map((row) => view(row, { isAdmin, viewerMemberId, allowMemberCustomTools })),
  };
}

/** Add a team server (admins) or personal server (any member when allowMemberCustomTools is on). */
export async function addMcpServer(actor: OrgActor, body: unknown): Promise<{ ok: true; server: McpServerView } | Failure> {
  const fields = record(body);
  if (!fields) return fail(400, "invalid_input");
  const member = await resolveActorMember(actor);
  const isAdmin = isOrgAdminRole(member?.role ?? actor.role);
  if ("scope" in fields && fields.scope !== "team" && fields.scope !== "personal") return fail(400, "invalid_input");
  const scope: "team" | "personal" = fields.scope === "personal" || fields.scope === "team"
    ? fields.scope
    : (isAdmin ? "team" : "personal");
  if (scope === "team" && !isAdmin) return fail(403, "forbidden_role");
  if (scope === "personal") {
    if (!member) return fail(403, "forbidden_role");
    if (!await isMemberCustomToolsAllowed(actor.organizationId)) return fail(403, "member_custom_tools_disabled");
    if (fields.allowExternalChannels === true) return fail(400, "invalid_input");
  }
  const name = normalizeMcpServerName(fields.name);
  if (!name) return fail(400, "invalid_name");
  const url = checkUrl(fields.url);
  if (!url.ok) return url;
  if ("allowExternalChannels" in fields && typeof fields.allowExternalChannels !== "boolean") return fail(400, "invalid_input");
  const credentials = sealCredentials(fields.auth ?? { type: "none" });
  if (!credentials.ok) return credentials;
  if (!credentials.oauthCiphertext) captureProductEvent("waka_connection_started", { userId: actor.userId, orgId: actor.organizationId }, {
    kind: "connector", provider_class: "custom_mcp", method: credentials.headersCiphertext ? "headers" : "none", scope, entry_point: "console",
  });
  const created = await createMcpServer({
    organizationId: actor.organizationId,
    createdByUserId: actor.userId,
    ownerMemberId: scope === "personal" ? member!.id : null,
    name,
    url: url.url,
    ...(scope === "team" && typeof fields.allowExternalChannels === "boolean" ? { allowExternalChannels: fields.allowExternalChannels } : {}),
    headersCiphertext: credentials.headersCiphertext,
    oauthCiphertext: credentials.oauthCiphertext,
  });
  if (!created.ok) {
    captureProductEvent("waka_connection_failed", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "custom_mcp", phase: "submit", reason: "conflict",
    });
    return nameConflict(actor.organizationId, scope === "team" ? name : undefined);
  }
  // Analytics never gets the server's own name or URL. An OAuth server counts once authorized (completeMcpOAuth).
  if (!credentials.oauthCiphertext) {
    captureConversion("waka_connector_connected", actor.userId, undefined, {
      org_id: actor.organizationId, connector: "custom_mcp", auth: credentials.headersCiphertext ? "headers" : "none", scope, reconnect: false,
    });
  }
  return readView(actor, created.id, { isAdmin, viewerMemberId: member?.id });
}

/** Update only supplied fields. Team servers require an admin; personal servers require their owner. */
export async function editMcpServer(actor: OrgActor, id: string, body: unknown): Promise<{ ok: true; server: McpServerView } | Failure> {
  const fields = record(body);
  if (!fields) return fail(400, "invalid_input");
  const member = await resolveActorMember(actor);
  const isAdmin = isOrgAdminRole(member?.role ?? actor.role);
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
  const existing = await readMcpServer(actor.organizationId, id, member ? { viewerMemberId: member.id } : undefined);
  if (!existing) return fail(404, "not_found");
  if (existing.ownerMemberId !== null) {
    if (!member || existing.ownerMemberId !== member.id) return fail(404, "not_found");
    if (!await isMemberCustomToolsAllowed(actor.organizationId)) return fail(403, "member_custom_tools_disabled");
    if (patch.allowExternalChannels === true) return fail(400, "invalid_input");
  }
  const updated = await updateMcpServer(actor.organizationId, id, patch, { memberId: member?.id ?? "", isAdmin });
  if (!updated.ok) {
    if (updated.error === "name_taken") return nameConflict(actor.organizationId, isAdmin && !existing.ownerMemberId ? patch.name : undefined);
    const statuses = { not_found: 404, forbidden_role: 403, auth_required: 400, secret_unavailable: 500 };
    return fail(statuses[updated.error], updated.error);
  }
  if (patch.allowExternalChannels !== undefined) captureProductEvent("waka_connection_scope_changed", { userId: actor.userId, orgId: actor.organizationId, source: actor.source }, {
    kind: "custom_mcp", scope: "team", external_access: patch.allowExternalChannels,
  });
  return readView(actor, id, { isAdmin, viewerMemberId: member?.id });
}

export async function removeMcpServer(actor: OrgActor, id: string): Promise<{ ok: true } | Failure> {
  const member = await resolveActorMember(actor);
  const isAdmin = isOrgAdminRole(member?.role ?? actor.role);
  const removed = await deleteMcpServerForActor(actor.organizationId, id, { memberId: member?.id ?? "", isAdmin });
  if (removed.status === "not_found") return fail(404, "not_found");
  if (removed.status === "forbidden_role") return fail(403, "forbidden_role");
  captureConversion("waka_connector_disconnected", actor.userId, undefined, { org_id: actor.organizationId, connector: "custom_mcp" });
  return { ok: true };
}

export type McpTestResult =
  /** server.icon is the icon the server declares, when Waka will show it (lib/mcp-icon.ts). */
  | { ok: true; server: { name: string; version: string; icon?: string } | null; tools: Array<{ name: string; description?: string }> }
  | { ok: false; error: string; status?: number; detail?: string };

/**
 * Test connection: handshake and list tools.
 * With id: tests a saved visible server (members may test team servers, owners may test their personal servers).
 * With url or auth overrides: allowed for admins (team/new), owners editing their own personal server, or members creating a personal server while enabled.
 */
export async function testMcpServer(actor: OrgActor, body: unknown): Promise<{ ok: true; result: McpTestResult } | Failure> {
  const fields = record(body);
  if (!fields) return fail(400, "invalid_input");
  const member = await resolveActorMember(actor);
  const isAdmin = isOrgAdminRole(member?.role ?? actor.role);
  const viewerMemberId = member?.id;
  const id = typeof fields.id === "string" && fields.id ? fields.id : null;
  const overrides = "url" in fields || "auth" in fields;
  const stored = id ? await readMcpServer(actor.organizationId, id, viewerMemberId ? { viewerMemberId } : undefined) : null;
  if (id && !stored) return fail(404, "not_found");
  if (!stored && !overrides) return fail(400, "invalid_input");
  if (stored?.ownerMemberId && !await isMemberCustomToolsAllowed(actor.organizationId)) {
    return fail(403, "member_custom_tools_disabled");
  }
  const canManageTarget = stored
    ? (stored.ownerMemberId ? Boolean(viewerMemberId && stored.ownerMemberId === viewerMemberId) : isAdmin)
    : (isAdmin || Boolean(member && await isMemberCustomToolsAllowed(actor.organizationId)));
  if (overrides && !canManageTarget) return fail(403, "forbidden_role");
  const url = checkUrl("url" in fields ? fields.url : stored?.url);
  if (!url.ok) return url;
  if (record(fields.auth)?.type === "oauth") return fail(400, "invalid_auth");
  function tested(result: McpTestResult, authMethod: McpAuthType) {
    if (fields?.manual === true) captureProductEvent("waka_connection_test_finished", { userId: actor.userId, orgId: actor.organizationId, source: actor.source }, {
      kind: "custom_mcp", auth_method: authMethod, outcome: result.ok ? "success" : "failed",
      ...(!result.ok && { reason: ["unauthorized", "not_authorized"].includes(result.error) ? "authentication" : "other" }),
    });
    return { ok: true as const, result };
  }
  if (stored?.oauthCiphertext && !("auth" in fields)) {
    // OAuth servers are tested with their grant, which only exists for the saved URL.
    if (url.url !== stored.url) return tested({ ok: false, error: "not_authorized" }, "oauth");
    return tested(await probeOAuth(actor, stored.id, url.url, canManageTarget), "oauth");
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
  return tested(await probe(url.url, headers, canManageTarget), authSummary(headers).type);
}

async function probe(url: string, headers: Record<string, string>, includeDetail: boolean): Promise<McpTestResult> {
  const probed = await probeMcpServer(
    { url, headers },
    { timeoutMs: TEST_TIMEOUT_MS, signal: AbortSignal.timeout(TEST_TIMEOUT_MS * 2), allowPrivateNetwork: mcpAllowPrivateNetwork() },
  );
  if (!probed.ok) {
    // Server details are manager-only: members can test saved team servers, but details may contain content echoed by the server.
    if (includeDetail) return probed;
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
async function probeOAuth(actor: OrgActor, id: string, url: string, includeDetail: boolean): Promise<McpTestResult> {
  try {
    const token = await mcpOAuthToken(actor.organizationId, id, undefined, url);
    const first = await probe(url, { Authorization: `Bearer ${token}` }, includeDetail);
    if (first.ok || first.error !== "unauthorized") return first;
    const fresh = await mcpOAuthToken(actor.organizationId, id, token, url);
    return fresh === token ? first : await probe(url, { Authorization: `Bearer ${fresh}` }, includeDetail);
  } catch (error) {
    return { ok: false, error: credentialError(error) };
  }
}

function credentialError(error: unknown) {
  if (!(error instanceof McpOAuthError)) return "secret_unavailable";
  return error.code === "not_authorized" ? "not_authorized" : `oauth_${error.code}`;
}

/** Why the tools of a saved server could not be read. `detail` can repeat what the server said, so only admins may see it. */
type McpProbeError = { error: string; status?: number; detail?: string };

/** A saved server's tools with the saved setting for each. Pass `viewerMemberId` to enforce personal server visibility. */
export async function mcpServerTools(organizationId: string, id: string, signal: AbortSignal, viewerMemberId?: string) {
  const row = await readMcpServer(organizationId, id, viewerMemberId ? { viewerMemberId } : undefined);
  if (!row) return null;
  if (!viewerMemberId && row.ownerMemberId) return null;
  let probeError: McpProbeError | undefined;
  const listed = await withMcpServer(organizationId, row, { source: "web", timeoutMs: TEST_TIMEOUT_MS, signal: AbortSignal.any([signal, AbortSignal.timeout(TEST_TIMEOUT_MS * 2)]) },
    async (session, secrets) => redactDeep(await session.listTools(), secrets)).catch((error: unknown) => {
    signal.throwIfAborted();
    probeError = error instanceof McpClientError
      ? { error: error.code, ...(error.status !== undefined && { status: error.status }), ...(error.detail && { detail: error.detail }) }
      : { error: credentialError(error) };
    return [];
  });
  const found = new Map(listed.map(tool => [tool.name, tool]));
  const overrides = await toolPolicyStore({ organizationId, source: "mcp", targetId: id }).list();
  const tools = Array.from(new Set([...found.keys(), ...overrides.keys()]), (actionId): ConnectorTool => {
    const tool = found.get(actionId);
    const defaultMode = defaultMcpToolMode(tool?.annotations);
    const overrideMode = overrides.get(actionId) ?? null;
    return { actionId, name: tool?.title ?? actionId, description: (tool?.description ?? "").slice(0, 300), available: !!tool,
      defaultMode, overrideMode, effectiveMode: overrideMode ?? defaultMode };
  });
  const scope = row.ownerMemberId ? "personal" as const : "team" as const;
  return {
    account: { source: "mcp" as const, targetId: id, label: row.name, scope, status: probeError ? "unreachable" : "active" },
    ownerMemberId: row.ownerMemberId,
    allowExternalChannels: row.allowExternalChannels, tools, overrides, probeError,
  };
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

function view(
  row: McpServerRecord,
  options: { isAdmin: boolean; viewerMemberId?: string; allowMemberCustomTools: boolean },
): McpServerView {
  let auth: McpServerView["auth"];
  if (row.oauthCiphertext) {
    auth = { type: "oauth", headerNames: [], authorized: mcpReady(row) };
  } else {
    try {
      auth = authSummary(openMcpHeaders(row.headersCiphertext));
    } catch {
      auth = { type: "headers", headerNames: [] };
    }
  }
  const scope = row.ownerMemberId ? "personal" : "team";
  const canManage = scope === "personal" ? Boolean(options.viewerMemberId && row.ownerMemberId === options.viewerMemberId) : options.isAdmin;
  return {
    id: row.id,
    name: row.name,
    // URLs can carry keys, in the query (Amap) or the path (Zapier). Only managers (admins for team, owner for personal) get the full URL.
    url: canManage ? row.url : originOf(row.url),
    scope,
    canManage,
    ...(scope === "personal" && !options.allowMemberCustomTools ? { pausedByAdmin: true } : {}),
    enabled: row.enabled,
    allowExternalChannels: row.allowExternalChannels,
    auth,
    icons: mcpFaviconUrls(row.url),
    addedBy: row.createdBy ? { name: row.createdBy.name, email: row.createdBy.email, image: memberPhotoUrl(row.createdBy.id, row.createdBy.image) } : null,
    addedAt: row.createdAt.toISOString(),
  };
}

async function readView(
  actor: OrgActor,
  id: string,
  options: { isAdmin: boolean; viewerMemberId?: string },
): Promise<{ ok: true; server: McpServerView } | Failure> {
  const [row, allowMemberCustomTools] = await Promise.all([
    readMcpServer(actor.organizationId, id, options.viewerMemberId ? { viewerMemberId: options.viewerMemberId } : undefined),
    isMemberCustomToolsAllowed(actor.organizationId),
  ]);
  return row ? { ok: true, server: view(row, { ...options, allowMemberCustomTools }) } : fail(404, "not_found");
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
