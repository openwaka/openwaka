import { McpOAuthError, readMcpOAuthState, type McpOAuthState } from "@waka/connector-client/mcp-oauth";
import { withMcpOAuthLock } from "@waka/db";
import { captureProductEvent } from "./analytics/product-server";

/** Run fn on the server's grant under its row lock. */
export async function lockMcpOAuth<T>(
  organizationId: string,
  id: string,
  fn: (state: McpOAuthState) => Promise<{ value: T; next?: McpOAuthState }>,
  source: "agent" | "web" = "web",
): Promise<T> {
  let lostGrant = false;
  const locked = await withMcpOAuthLock(organizationId, id, async (raw) => {
    const current = readMcpOAuthState(raw);
    const result = await fn(current);
    lostGrant = Boolean(current.grant && result.next && !result.next.grant);
    return result;
  });
  if (!locked) throw new McpOAuthError("not_authorized", source === "agent" ? "The MCP server is unavailable." : "The MCP server no longer exists.");
  if (lostGrant) captureProductEvent("waka_connection_reauth_required", { orgId: organizationId, source }, {
    provider_class: "custom_mcp", reason: "grant_lost", scope: "team",
  });
  return locked.value;
}
