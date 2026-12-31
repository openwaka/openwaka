import { mcpClientMetadata } from "@/lib/api/mcp-oauth";
import { registeredOrigin } from "@/lib/previous-hosts";

export const dynamic = "force-dynamic";

/** Waka's OAuth client ID metadata document for team MCP servers (its URL is the client_id). Public; only served over HTTPS deployments. Servers that know an earlier domain keep getting that domain's document. */
export function GET(request: Request) {
  const metadata = mcpClientMetadata(registeredOrigin(request));
  if (!metadata) return new Response(null, { status: 404 });
  return Response.json(metadata, { headers: { "cache-control": "public, max-age=300" } });
}
