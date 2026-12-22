import { McpOAuthError, readMcpOAuthState, type McpOAuthState } from "@waka/connector-client/mcp-oauth";
import { listEnabledMcpServers, openMcpOAuth, withMcpOAuthLock } from "@waka/db";
import { captureProductEvent } from "./analytics/product-server";

/** Local readiness only. A refreshable grant still counts during reauthorization. */
export function mcpReady(server: { oauthCiphertext?: string | null }): boolean {
  if (!server.oauthCiphertext) return true;
  try {
    const tokens = readMcpOAuthState(openMcpOAuth(server.oauthCiphertext)).grant?.tokens;
    return !!tokens && (!!tokens.refreshToken || tokens.expiresAt === undefined || tokens.expiresAt > Date.now());
  } catch {
    return false;
  }
}

export async function listReadyMcpServers(orgId: string, options?: { externalOnly?: boolean }) {
  return (await listEnabledMcpServers(orgId, options)).filter(mcpReady);
}

/** Run fn on the server's grant under its row lock. */
export async function lockMcpOAuth<T>(
  organizationId: string,
  id: string,
  fn: (state: McpOAuthState, url: string) => Promise<{ value: T; next?: McpOAuthState }>,
  source: "agent" | "web" = "web",
  expected?: { url: string; externalOnly?: boolean },
): Promise<T> {
  let lostGrant = false;
  const locked = await withMcpOAuthLock(organizationId, id, async (raw, server) => {
    if (!raw || (expected && server.url !== expected.url) ||
        (source === "agent" && (!server.enabled || (expected?.externalOnly && !server.allowExternalChannels)))) {
      throw new McpOAuthError("not_authorized", "The MCP server is unavailable.");
    }
    const current = readMcpOAuthState(raw);
    const result = await fn(current, server.url);
    lostGrant = Boolean(current.grant && result.next && !result.next.grant);
    return result;
  });
  if (!locked) throw new McpOAuthError("not_authorized", source === "agent" ? "The MCP server is unavailable." : "The MCP server no longer exists.");
  if (lostGrant) captureProductEvent("waka_connection_reauth_required", { orgId: organizationId, source }, {
    provider_class: "custom_mcp", reason: "grant_lost", scope: "team",
  });
  return locked.value;
}
