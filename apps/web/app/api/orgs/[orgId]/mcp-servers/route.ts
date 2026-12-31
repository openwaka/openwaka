import type { McpServerList } from "@waka/protocol/api";
import { addMcpServer, listMcpServerViews } from "@/lib/api/mcp-servers";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** Team custom MCP servers. Members can read; credentials expose only the auth type and header names. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await listMcpServerViews(ctx.actor) satisfies McpServerList);
}

/** Add a server. Admins only. */
export async function POST(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const body = await readJson(request);
  if (body === undefined) return json({ error: "invalid_json" }, 400);
  const result = await addMcpServer(ctx.actor, body);
  if (!result.ok) return json({ error: result.error, pluginName: result.pluginName }, result.status);
  return json({ server: result.server }, 201);
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}
