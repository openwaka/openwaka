import { freshMcpAccessToken, McpOAuthError, readMcpOAuthState, type McpOAuthState } from "@waka/connector-client/mcp-oauth";
import { listEnabledMcpServers, openMcpOAuth, withMcpOAuthLock } from "@waka/db";
import { activeMcpService, activeMcpServices } from "./api/plugin-service-access";
import { captureProductEvent } from "./analytics/product-server";
import { notifyMcpSignInLost } from "./notification-emails";

type StoredServer = { oauthCiphertext?: string | null };

function grantTokens(server: StoredServer) {
  try {
    return readMcpOAuthState(openMcpOAuth(server.oauthCiphertext!)).grant?.tokens;
  } catch {
    return undefined;
  }
}

/** Local readiness only. A refreshable grant still counts during reauthorization. */
export function mcpReady(server: StoredServer): boolean {
  if (!server.oauthCiphertext) return true;
  const tokens = grantTokens(server);
  return !!tokens && (!!tokens.refreshToken || tokens.expiresAt === undefined || tokens.expiresAt > Date.now());
}

export async function listReadyMcpServers(orgId: string, options?: { externalOnly?: boolean; ownerMemberId?: string }) {
  return activeMcpServices(orgId, (await listEnabledMcpServers(orgId, options)).filter(mcpReady));
}

/** Plugin-owned services can only be managed on the installation page. */
export const mcpServerPath = (id: string, installation?: string | null) =>
  installation ? `/connector?plugin=${encodeURIComponent(installation)}` : `/connector/mcp/${encodeURIComponent(id)}`;

/** The enabled servers that work now, and those that wait for someone to sign in to them. */
export async function mcpServersByReadiness(orgId: string, options?: { externalOnly?: boolean; ownerMemberId?: string }) {
  const servers = await activeMcpServices(orgId, await listEnabledMcpServers(orgId, options));
  const waiting = servers.filter(server => !mcpReady(server));
  // An access token that ran out with no refresh token is lost the same way as a refused refresh. Dropping it here lets the
  // owner or admins hear about it once, although nothing calls a server that is no longer offered.
  await Promise.all(waiting.filter(grantTokens).map(({ id }) =>
    freshMcpAccessToken({ lock: fn => lockMcpOAuth(orgId, id, fn, "agent") }).catch(() => null)));
  return { ready: servers.filter(mcpReady), waiting };
}

/** Run fn on the server's grant under its row lock. */
export async function lockMcpOAuth<T>(
  organizationId: string,
  id: string,
  fn: (state: McpOAuthState, url: string, server: { ownerMemberId: string | null }) => Promise<{ value: T; next?: McpOAuthState; tokenRefresh?: true }>,
  source: "agent" | "web" = "web",
  expected?: { url: string; externalOnly?: boolean },
): Promise<T> {
  let lostGrant = false;
  let installation: string | null = null;
  let lostScope: "team" | "personal" = "team";
  const locked = await withMcpOAuthLock(organizationId, id, async (raw, server) => {
    if (!raw || !await activeMcpService(organizationId, server) || (expected && server.url !== expected.url) ||
        (source === "agent" && (!server.enabled || (expected?.externalOnly && (server.ownerMemberId !== null || !server.allowExternalChannels))))) {
      throw new McpOAuthError("not_authorized", "The MCP server is unavailable.");
    }
    const current = readMcpOAuthState(raw);
    const result = await fn(current, server.url, { ownerMemberId: server.ownerMemberId });
    if (result.next && !await activeMcpService(organizationId, server)) {
      throw new McpOAuthError("not_authorized", "The MCP server is unavailable.");
    }
    lostGrant = Boolean(current.grant && result.next && !result.next.grant);
    installation = server.pluginInstallationId;
    lostScope = server.ownerMemberId ? "personal" : "team";
    return result;
  });
  if (!locked) throw new McpOAuthError("not_authorized", source === "agent" ? "The MCP server is unavailable." : "The MCP server no longer exists.");
  if (lostGrant) {
    captureProductEvent("waka_connection_reauth_required", { orgId: organizationId, source }, {
      provider_class: "custom_mcp", reason: "grant_lost", scope: lostScope,
    });
    await notifyMcpSignInLost(organizationId, id, mcpServerPath(id, installation));
  }
  return locked.value;
}
