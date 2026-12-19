import { lockMcpOAuth } from "../mcp-oauth-lock";
import { captureProductEvent } from "../analytics/product-server";
import { randomBytes } from "node:crypto";

import { mcpAllowPrivateNetwork } from "@waka/connector-client/mcp";
import {
  McpOAuthError,
  beginMcpAuthorization,
  finishMcpAuthorization,
  freshMcpAccessToken,
} from "@waka/connector-client/mcp-oauth";
import { openChannelSecret, readMcpServer, sealChannelSecret } from "@waka/db";

import { captureConversion } from "../analytics/server";
import { appBaseURL } from "../auth/origin";
import { requireOrgMember, type OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

/**
 * OAuth for custom team MCP servers on the page side. An admin starts authorization from the server's detail page; the
 * browser goes to the authorization server in a popup and comes back to /api/mcp-oauth/callback, which exchanges the code and
 * stores the grant, then sends the popup to /connector/callback (which tells the opener it returned and closes).
 *
 * Between start and callback, the PKCE verifier and state live in an encrypted, HttpOnly cookie scoped to the callback path,
 * bound to the admin and server; the discovery and client go into the grant's pending field. No table is involved.
 */

export const MCP_OAUTH_COOKIE = "waka_mcp_oauth";
const CALLBACK_PATH = "/api/mcp-oauth/callback";
const CLIENT_METADATA_PATH = "/oauth/mcp-client";
/** Waka's app icon (app/apple-icon.png), shown by authorization pages that display the client's logo. */
const LOGO_PATH = "/apple-icon.png";
const PENDING_MS = 10 * 60_000;
const OAUTH_TIMEOUT_MS = 15_000;

type Pending = { serverId: string; organizationId: string; userId: string; state: string; codeVerifier: string; expiresAt: number };

export type McpOAuthStartError =
  | "forbidden_role"
  | "not_found"
  | "not_oauth"
  | "app_url_missing"
  | "secret_unavailable"
  | `oauth_${McpOAuthError["code"]}`;

function options(): { allowPrivateNetwork: boolean; timeoutMs: number } {
  return { allowPrivateNetwork: mcpAllowPrivateNetwork(), timeoutMs: OAUTH_TIMEOUT_MS };
}

/** A usable access token for a saved OAuth server (connection test on the page). */
export function mcpOAuthToken(organizationId: string, id: string, rejected?: string): Promise<string> {
  return freshMcpAccessToken({ lock: (fn) => lockMcpOAuth(organizationId, id, fn), rejected, options: options() });
}

/**
 * Start authorizing a saved OAuth server: returns the authorization server URL for the popup and the pending cookie.
 * The grant in use stays until the callback succeeds; only pending is replaced, merged under the lock so a concurrent refresh is kept.
 */
export async function startMcpOAuth(
  actor: OrgActor,
  id: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true; authorizationUrl: string; cookie: string } | { ok: false; status: number; error: McpOAuthStartError }> {
  if (!isOrgAdminRole(actor.role)) return { ok: false, status: 403, error: "forbidden_role" };
  const stored = await readMcpServer(actor.organizationId, id);
  if (!stored) return { ok: false, status: 404, error: "not_found" };
  if (!stored.oauthCiphertext) return { ok: false, status: 400, error: "not_oauth" };
  const base = appBaseURL(env)?.replace(/\/+$/, "");
  if (!base) return { ok: false, status: 500, error: "app_url_missing" };
  const redirectUrl = `${base}${CALLBACK_PATH}`;
  const state = randomBytes(24).toString("base64url");
  try {
    const authorizationUrl = await lockMcpOAuth(actor.organizationId, id, async (current) => {
      const begun = await beginMcpAuthorization({
        serverUrl: stored.url,
        redirectUrl,
        state,
        current,
        // Over HTTPS only: authorization servers may refuse plain-HTTP metadata and logo URLs, and cannot fetch a local deployment.
        ...(base.startsWith("https://") ? { clientMetadataUrl: `${base}${CLIENT_METADATA_PATH}`, clientUri: base, logoUri: `${base}${LOGO_PATH}` } : {}),
        options: options(),
      });
      return { value: { url: begun.authorizationUrl, codeVerifier: begun.codeVerifier }, next: { ...current, pending: begun.next.pending } };
    });
    const pending: Pending = {
      serverId: id,
      organizationId: actor.organizationId,
      userId: actor.userId,
      state,
      codeVerifier: authorizationUrl.codeVerifier,
      expiresAt: Date.now() + PENDING_MS,
    };
    const sealed = sealChannelSecret(JSON.stringify(pending), env);
    captureProductEvent("waka_connection_started", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "custom_mcp", method: "oauth", scope: "team", entry_point: "console",
    });
    return { ok: true, authorizationUrl: authorizationUrl.url, cookie: pendingCookie(sealed, base, PENDING_MS / 1000) };
  } catch (error) {
    captureProductEvent("waka_connection_failed", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "custom_mcp", phase: "start", reason: error instanceof McpOAuthError ? "provider" : "configuration",
    });
    if (error instanceof McpOAuthError) return { ok: false, status: 400, error: `oauth_${error.code}` };
    return { ok: false, status: 500, error: "secret_unavailable" };
  }
}

/**
 * The authorization server sends the browser here. Check the pending cookie (state, expiry, same signed-in admin), exchange the
 * code under the lock, and store the grant. Whatever happens, clear the cookie and send the popup to /connector/callback; the
 * detail page then reads the server again to see whether it is authorized.
 */
export async function completeMcpOAuth(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
  member: typeof requireOrgMember = requireOrgMember,
): Promise<Response> {
  const base = appBaseURL(env)?.replace(/\/+$/, "") ?? new URL(request.url).origin;
  const done = new Response(null, {
    status: 302,
    headers: { location: `${base}/connector/callback`, "set-cookie": pendingCookie("", base, 0), "cache-control": "no-store" },
  });
  const url = new URL(request.url);
  const pending = readPending(request, env);
  const code = url.searchParams.get("code");
  if (!pending || pending.expiresAt < Date.now() || url.searchParams.get("state") !== pending.state) return done;
  if (!code && !url.searchParams.has("error")) return done;
  const ctx = await member(request, pending.organizationId);
  if (!ctx.ok || ctx.actor.userId !== pending.userId || !isOrgAdminRole(ctx.actor.role)) return done;
  const failed = (reason: "denied" | "provider") => captureProductEvent("waka_connection_failed", {
    userId: ctx.actor.userId, orgId: pending.organizationId, key: `${pending.serverId}/${pending.expiresAt}`, at: new Date(pending.expiresAt - PENDING_MS),
  }, { kind: "connector", provider_class: "custom_mcp", phase: "exchange", reason });
  if (!code) {
    failed(url.searchParams.get("error") === "access_denied" ? "denied" : "provider");
    return done;
  }
  try {
    let reconnect = false;
    await lockMcpOAuth(pending.organizationId, pending.serverId, async (current) => ({
      value: reconnect = Boolean(current.grant),
      next: await finishMcpAuthorization({ current, code, codeVerifier: pending.codeVerifier, redirectUrl: `${base}${CALLBACK_PATH}`, iss: url.searchParams.get("iss"), options: options() }),
    }));
    captureConversion("waka_connector_connected", ctx.actor.userId, undefined, {
      org_id: pending.organizationId, connector: "custom_mcp", auth: "oauth", scope: "team", reconnect,
    });
  } catch (error) {
    if (!(error instanceof McpOAuthError && error.code === "not_started")) failed("provider");
    // The detail page sees the server is still not authorized and says so.
  }
  return done;
}

/** Waka's OAuth client ID metadata document. Its URL is the client_id; authorization servers that support it skip registration. */
export function mcpClientMetadata(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null {
  const base = appBaseURL(env)?.replace(/\/+$/, "");
  if (!base?.startsWith("https://")) return null;
  return {
    client_id: `${base}${CLIENT_METADATA_PATH}`,
    client_name: "Waka",
    client_uri: base,
    logo_uri: `${base}${LOGO_PATH}`,
    redirect_uris: [`${base}${CALLBACK_PATH}`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

function pendingCookie(value: string, base: string, maxAgeSeconds: number): string {
  const secure = base.startsWith("https://") ? "; Secure" : "";
  return `${MCP_OAUTH_COOKIE}=${value}; Path=${CALLBACK_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secure}`;
}

function readPending(request: Request, env: NodeJS.ProcessEnv): Pending | null {
  const raw = request.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${MCP_OAUTH_COOKIE}=([^;]+)`))?.[1];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(openChannelSecret(raw, env)) as Partial<Pending>;
    if (
      typeof parsed.serverId === "string" &&
      typeof parsed.organizationId === "string" &&
      typeof parsed.userId === "string" &&
      typeof parsed.state === "string" &&
      typeof parsed.codeVerifier === "string" &&
      typeof parsed.expiresAt === "number"
    ) {
      return parsed as Pending;
    }
  } catch {
    // A cookie that cannot be read is treated as missing.
  }
  return null;
}
