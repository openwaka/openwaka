/**
 * OAuth for custom team MCP servers, following the MCP authorization spec: discover the protected resource and its authorization
 * server, get a client (Waka's client ID metadata document, or dynamic registration), run the authorization code flow with PKCE
 * and a resource indicator, and refresh tokens. Plugin setup may supply a team admin's registered client instead.
 * Every request goes through mcpFetch: public HTTPS only with DNS
 * checked on connect, the response size cap, and a timeout.
 *
 * The state is stored encrypted in mcp_server.oauthCiphertext (@waka/db sealMcpOAuth). This module only reads and returns it;
 * callers persist it, and refresh under the row lock (withMcpOAuthLock) so a rotated refresh token is never spent twice.
 */
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { InvalidClientError, InvalidGrantError, UnauthorizedClientError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationServerMetadata, OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { checkResourceAllowed, resourceUrlFromServerUrl } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import { parse as parseDomain } from "tldts";

import { McpClientError, asMcpClientError, mcpFetch, validateMcpUrl, type McpConnectOptions } from "./mcp";

/** Refresh this long before the access token expires. */
const MCP_TOKEN_SKEW_MS = 60_000;

type McpOAuthTokens = { accessToken: string; tokenType: string; refreshToken?: string; expiresAt?: number; scope?: string };

/** Where tokens come from and which client asks for them. metadata is the authorization server metadata at discovery time. */
type McpOAuthGrant = {
  authorizationServer: string;
  metadata?: AuthorizationServerMetadata;
  resource?: string;
  scope?: string;
  client: OAuthClientInformationMixed;
};

export type McpOAuthState = {
  /** The grant in use. */
  grant?: McpOAuthGrant & { tokens: McpOAuthTokens };
  /** An authorization that has started but not come back yet; the callback turns it into grant. */
  pending?: McpOAuthGrant & { state?: string; serverUrl?: string };
  /** User ID of whoever signed in last. Live data in Docs stops when it changes. */
  signedInBy?: string;
};

export type McpOAuthErrorCode =
  | "not_authorized"
  | "not_started"
  | "discovery_failed"
  | "registration_unsupported"
  | "registration_failed"
  | "token_failed"
  | "invalid_url"
  | "blocked_address"
  | "dns_failed"
  | "timeout"
  | "network";

export class McpOAuthError extends Error {
  constructor(
    readonly code: McpOAuthErrorCode,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "McpOAuthError";
  }
}

/** Validate the decrypted state loosely: keep the fields this module writes, drop anything else. */
export function readMcpOAuthState(raw: unknown): McpOAuthState {
  const state = record(raw);
  if (!state) return {};
  const out: McpOAuthState = {};
  const grant = readGrant(state.grant);
  const tokens = record(record(state.grant)?.tokens);
  if (grant && tokens && typeof tokens.accessToken === "string" && tokens.accessToken) {
    out.grant = {
      ...grant,
      tokens: {
        accessToken: tokens.accessToken,
        tokenType: typeof tokens.tokenType === "string" ? tokens.tokenType : "Bearer",
        ...(typeof tokens.refreshToken === "string" && tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        ...(typeof tokens.expiresAt === "number" ? { expiresAt: tokens.expiresAt } : {}),
        ...(typeof tokens.scope === "string" ? { scope: tokens.scope } : {}),
      },
    };
  }
  const pending = readGrant(state.pending);
  const flow = record(state.pending);
  if (pending) out.pending = {
    ...pending,
    ...(typeof flow?.state === "string" && { state: flow.state }),
    ...(typeof flow?.serverUrl === "string" && { serverUrl: flow.serverUrl }),
  };
  if (typeof state.signedInBy === "string") out.signedInBy = state.signedInBy;
  return out;
}

/** The access token while it has more than MCP_TOKEN_SKEW_MS left (or no expiry), otherwise null. */
function usableMcpAccessToken(state: McpOAuthState, now = Date.now()): string | null {
  const tokens = state.grant?.tokens;
  if (!tokens) return null;
  if (tokens.expiresAt !== undefined && tokens.expiresAt - MCP_TOKEN_SKEW_MS <= now) return null;
  return tokens.accessToken;
}

/**
 * Start authorizing: discover the authorization server, get a client, and build the authorization URL with PKCE, the state, and the
 * resource indicator. Returns the URL to open in the admin's browser, the PKCE verifier to keep until the callback, and the state to
 * store (pending holds the discovery and client; the grant in use is untouched until the callback succeeds).
 * clientMetadataUrl is Waka's client ID metadata document (HTTPS only); it is used when the authorization server supports it.
 * Otherwise Waka registers dynamically, as "Waka" with clientUri and logoUri when given (HTTPS deployments), so the authorization
 * page can show who is asking.
 */
export async function beginMcpAuthorization(input: {
  serverUrl: string;
  redirectUrl: string;
  state: string;
  current: McpOAuthState;
  /** Optional registration supplied by the admin outside the package. */
  registeredClient?: { clientId: string; clientSecret: string };
  clientMetadataUrl?: string;
  clientUri?: string;
  logoUri?: string;
  options?: McpConnectOptions;
}): Promise<{ authorizationUrl: string; codeVerifier: string; next: McpOAuthState }> {
  const options = input.options ?? {};
  const checked = validateMcpUrl(input.serverUrl, options);
  if (!checked.ok) throw new McpOAuthError(checked.code === "invalid_url" ? "invalid_url" : "blocked_address", "MCP address is not allowed.");
  const fetchFn = mcpFetch(options);

  let info: Awaited<ReturnType<typeof discoverOAuthServerInfo>>;
  try {
    info = await discoverOAuthServerInfo(checked.url, { fetchFn });
  } catch (error) {
    throw oauthFailure(error, "discovery_failed", "Could not discover the MCP server's authorization server.", options.signal);
  }
  const metadata = info.authorizationServerMetadata;
  if (metadata) checkAuthorizationServer(info.authorizationServerUrl, metadata);
  let resource = resourceUrlFromServerUrl(checked.url).href;
  const declared = info.resourceMetadata?.resource;
  if (declared) {
    if (!checkResourceAllowed({ requestedResource: checked.url, configuredResource: declared })) {
      throw new McpOAuthError("discovery_failed", "The MCP server's protected resource metadata names a different resource.");
    }
    resource = declared;
  }
  const scopes = info.resourceMetadata?.scopes_supported;
  const scope = scopes && scopes.length > 0 ? scopes.join(" ") : undefined;

  let client: OAuthClientInformationMixed;
  if (input.registeredClient) {
    if (!metadata || !input.registeredClient.clientId.trim() || !input.registeredClient.clientSecret.trim()) {
      throw new McpOAuthError("registration_failed", "Check the service's metadata and client registration.");
    }
    client = { client_id: input.registeredClient.clientId, client_secret: input.registeredClient.clientSecret };
  } else if (input.clientMetadataUrl && metadata?.client_id_metadata_document_supported === true) {
    client = { client_id: input.clientMetadataUrl };
  } else if (metadata && !metadata.registration_endpoint) {
    throw new McpOAuthError("registration_unsupported", "The authorization server supports neither dynamic client registration nor Setall's client ID metadata document.");
  } else {
    try {
      client = await registerClient(info.authorizationServerUrl, {
        metadata,
        clientMetadata: {
          client_name: "Setall",
          ...(input.clientUri ? { client_uri: input.clientUri } : {}),
          ...(input.logoUri ? { logo_uri: input.logoUri } : {}),
          redirect_uris: [input.redirectUrl],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          ...(scope ? { scope } : {}),
        },
        fetchFn,
      });
    } catch (error) {
      throw oauthFailure(error, "registration_failed", "Dynamic client registration failed.", options.signal);
    }
  }

  const started = await startAuthorization(info.authorizationServerUrl, {
    metadata,
    clientInformation: input.registeredClient ? { client_id: client.client_id } : client,
    redirectUrl: input.redirectUrl,
    state: input.state,
    resource: new URL(resource),
    ...(scope ? { scope } : {}),
  });
  const authorizationUrl = started.authorizationUrl;
  if (authorizationUrl.protocol !== "https:" && !(options.allowPrivateNetwork && authorizationUrl.protocol === "http:")) {
    throw new McpOAuthError("discovery_failed", "The authorization endpoint is not HTTPS.");
  }
  return {
    authorizationUrl: authorizationUrl.href,
    codeVerifier: started.codeVerifier,
    next: {
      ...input.current,
      pending: { state: input.state, serverUrl: input.serverUrl, authorizationServer: info.authorizationServerUrl, ...(metadata ? { metadata } : {}), resource, ...(scope ? { scope } : {}), client },
    },
  };
}

/**
 * Issuer identifiers compare as exact strings (RFC 8414 section 3.3, RFC 9207 section 2.4). The one allowance is the
 * expected value the MCP SDK builds itself when a server has no protected resource metadata: `new URL("/", server)`
 * always ends in "/", while the server's issuer for its bare origin usually does not.
 */
function sameIssuer(actual: string, expected: string) {
  if (actual === expected) return true;
  try {
    return actual + "/" === expected && new URL(expected).pathname === "/" && !new URL(expected).search;
  } catch {
    return false;
  }
}

/** Same origin, or HTTPS on the same registrable domain (public suffix list, including private suffixes). */
function sameSite(endpoint: URL, issuer: URL) {
  if (endpoint.origin === issuer.origin) return true;
  if (endpoint.protocol !== "https:" || issuer.protocol !== "https:") return false;
  const domain = parseDomain(issuer.hostname, { allowPrivateDomains: true }).domain;
  return !!domain && parseDomain(endpoint.hostname, { allowPrivateDomains: true }).domain === domain;
}

/**
 * The authorization server must identify as the server we discovered (RFC 8414 section 3.3), and its endpoints must
 * belong to that server's site, so one server's metadata cannot send the user to another server's authorization page
 * and receive that server's code at its own token endpoint.
 */
function checkAuthorizationServer(authorizationServerUrl: string, metadata: AuthorizationServerMetadata) {
  if (!sameIssuer(metadata.issuer, authorizationServerUrl)) {
    throw new McpOAuthError("discovery_failed", "The authorization server metadata names a different issuer.");
  }
  const issuer = new URL(metadata.issuer);
  for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint]) {
    if (endpoint && !sameSite(new URL(endpoint), issuer)) {
      throw new McpOAuthError("discovery_failed", "The authorization server's endpoints are on a different site than its issuer.");
    }
  }
}

/** Finish authorizing in the callback: exchange the code with the PKCE verifier and make the pending grant the one in use. */
export async function finishMcpAuthorization(input: {
  current: McpOAuthState;
  code: string;
  codeVerifier: string;
  redirectUrl: string;
  /** The callback's `iss` parameter (RFC 9207), when the authorization server sent one. */
  iss?: string | null;
  options?: McpConnectOptions;
  now?: number;
}): Promise<McpOAuthState> {
  const pending = input.current.pending;
  if (!pending) throw new McpOAuthError("not_started", "No authorization is in progress for this MCP server.");
  const options = input.options ?? {};
  // Compare with the issuer the metadata named, exactly; without metadata, with the discovered server.
  const iss = input.iss ?? null;
  const issuerMismatch = iss !== null && (pending.metadata ? iss !== pending.metadata.issuer : !sameIssuer(iss, pending.authorizationServer));
  if (iss !== null ? issuerMismatch : (pending.metadata as { authorization_response_iss_parameter_supported?: unknown } | undefined)?.authorization_response_iss_parameter_supported === true) {
    throw new McpOAuthError("token_failed", "The authorization response came from a different authorization server.");
  }
  let tokens: OAuthTokens;
  try {
    tokens = await exchangeAuthorization(pending.authorizationServer, {
      metadata: pending.metadata,
      clientInformation: pending.client,
      authorizationCode: input.code,
      codeVerifier: input.codeVerifier,
      redirectUri: input.redirectUrl,
      ...(pending.resource ? { resource: new URL(pending.resource) } : {}),
      fetchFn: mcpFetch(options),
    });
  } catch (error) {
    throw oauthFailure(error, "token_failed", "The authorization server did not issue tokens.", options.signal);
  }
  const { pending: _done, ...rest } = input.current;
  const { state: _state, serverUrl: _url, ...grant } = pending;
  return { ...rest, grant: { ...grant, tokens: toTokens(tokens, input.now ?? Date.now()) } };
}

/**
 * A usable access token, refreshing it when it is about to expire or was just rejected (rejected is the token the server refused).
 * lock runs the callback under the server's row lock and persists next; if another holder refreshed meanwhile, its token is used.
 * A refresh the authorization server refuses (invalid_grant, revoked client) drops the grant so the page asks an admin to authorize
 * again, and this throws not_authorized.
 */
export async function freshMcpAccessToken(input: {
  lock: <T>(fn: (current: McpOAuthState) => Promise<{ value: T; next?: McpOAuthState; tokenRefresh?: true }>) => Promise<T>;
  rejected?: string;
  options?: McpConnectOptions;
  now?: () => number;
}): Promise<string> {
  const now = input.now ?? Date.now;
  const token = await input.lock<string | null>(async (state) => {
    const usable = usableMcpAccessToken(state, now());
    if (usable && usable !== input.rejected) return { value: usable };
    const grant = state.grant;
    if (!grant?.tokens.refreshToken) return { value: null, ...(grant ? { next: withoutGrant(state) } : {}) };
    let tokens: OAuthTokens;
    try {
      tokens = await refreshAuthorization(grant.authorizationServer, {
        metadata: grant.metadata,
        clientInformation: grant.client,
        refreshToken: grant.tokens.refreshToken,
        ...(grant.resource ? { resource: new URL(grant.resource) } : {}),
        fetchFn: mcpFetch(input.options ?? {}),
      });
    } catch (error) {
      if (error instanceof InvalidGrantError || error instanceof InvalidClientError || error instanceof UnauthorizedClientError) {
        return { value: null, next: withoutGrant(state) };
      }
      throw oauthFailure(error, "token_failed", "Refreshing the MCP access token failed.", input.options?.signal);
    }
    const fresh = toTokens(tokens, now(), grant.tokens.refreshToken);
    return { value: fresh.accessToken, next: { ...state, grant: { ...grant, tokens: fresh } }, tokenRefresh: true };
  });
  if (!token) throw new McpOAuthError("not_authorized", "A team admin needs to authorize this MCP server again.");
  return token;
}

function withoutGrant(state: McpOAuthState): McpOAuthState {
  const { grant: _gone, ...rest } = state;
  return rest;
}

/** Servers may omit a new refresh token on refresh; keep the old one then. */
function toTokens(tokens: OAuthTokens, now: number, previousRefresh?: string): McpOAuthTokens {
  const refresh = tokens.refresh_token ?? previousRefresh;
  return {
    accessToken: tokens.access_token,
    tokenType: tokens.token_type || "Bearer",
    ...(refresh ? { refreshToken: refresh } : {}),
    ...(typeof tokens.expires_in === "number" ? { expiresAt: now + tokens.expires_in * 1000 } : {}),
    ...(tokens.scope ? { scope: tokens.scope } : {}),
  };
}

function oauthFailure(error: unknown, fallback: McpOAuthErrorCode, message: string, signal?: AbortSignal): McpOAuthError {
  if (error instanceof McpOAuthError) return error;
  const mapped: McpClientError = asMcpClientError(error, [], signal);
  if (mapped.code === "blocked_address" || mapped.code === "invalid_url" || mapped.code === "dns_failed" || mapped.code === "timeout") {
    return new McpOAuthError(mapped.code, message);
  }
  if (mapped.code === "network") return new McpOAuthError("network", message);
  const detail = error instanceof Error ? error.message.slice(0, 300) : undefined;
  return new McpOAuthError(fallback, message, detail);
}

function readGrant(raw: unknown): McpOAuthGrant | null {
  const grant = record(raw);
  const client = record(grant?.client);
  if (!grant || typeof grant.authorizationServer !== "string" || !client || typeof client.client_id !== "string") return null;
  return {
    authorizationServer: grant.authorizationServer,
    ...(record(grant.metadata) ? { metadata: grant.metadata as AuthorizationServerMetadata } : {}),
    ...(typeof grant.resource === "string" ? { resource: grant.resource } : {}),
    ...(typeof grant.scope === "string" ? { scope: grant.scope } : {}),
    client: client as OAuthClientInformationMixed,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
