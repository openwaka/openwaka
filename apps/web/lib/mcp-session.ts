import { McpClientError, McpSession, mcpAllowPrivateNetwork, mcpSecretValues, redactMcpSecrets } from "@waka/connector-client/mcp";
import { freshMcpAccessToken } from "@waka/connector-client/mcp-oauth";
import { openMcpHeaders } from "@waka/db";

import { lockMcpOAuth } from "./mcp-oauth-lock";

type SavedServer = { id: string; url: string; headersCiphertext: string | null; oauthCiphertext: string | null };
type Options = {
  signal: AbortSignal; timeoutMs: number;
  /** "agent" also requires the server to be on, and open to external channels with `externalOnly`. */
  source: "agent" | "web"; externalOnly?: boolean;
};

/** Remove a server's credentials from everything it returns, names and keys included. */
export function redactDeep<T>(value: T, secrets: readonly string[]): T;
export function redactDeep(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return redactMcpSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, secrets));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [redactMcpSecrets(key, secrets), redactDeep(item, secrets)]));
  }
  return value;
}

/**
 * One session with a saved server. `secrets` are the credential values to remove from what the server returns.
 * A server that answers 401 did not run the request, so only then is the OAuth token refreshed and `run` started once more.
 */
export async function withMcpServer<T>(organizationId: string, { id, url, headersCiphertext, oauthCiphertext }: SavedServer,
  { signal, timeoutMs, source, externalOnly }: Options, run: (session: McpSession, secrets: readonly string[]) => Promise<T>): Promise<T> {
  const options = { allowPrivateNetwork: mcpAllowPrivateNetwork(), signal, timeoutMs };
  async function connect(headers: Record<string, string>) {
    const session = await McpSession.open({ url, headers }, options);
    try {
      return await run(session, mcpSecretValues(headers));
    } finally {
      await session.close();
    }
  }
  if (!oauthCiphertext) return connect(openMcpHeaders(headersCiphertext));
  const bearer = async (rejected?: string) =>
    freshMcpAccessToken({ rejected, options, lock: refresh => lockMcpOAuth(organizationId, id, refresh, source, { url, externalOnly }) });
  const token = await bearer();
  try {
    return await connect({ Authorization: `Bearer ${token}` });
  } catch (error) {
    if (!(error instanceof McpClientError) || error.status !== 401) throw error;
    return connect({ Authorization: `Bearer ${await bearer(token)}` });
  }
}
