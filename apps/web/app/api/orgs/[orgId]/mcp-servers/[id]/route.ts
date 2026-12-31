import { editMcpServer, removeMcpServer } from "@/lib/api/mcp-servers";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; id: string }> };

/** Update name, URL, authentication, or enabled state. Admins only; omitting auth preserves existing credentials. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const result = await editMcpServer(ctx.actor, id, body);
  if (!result.ok) return json({ error: result.error, pluginName: result.pluginName }, result.status);
  return json({ server: result.server });
}

/** Delete. Admins only. */
export async function DELETE(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await removeMcpServer(ctx.actor, id);
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ status: "deleted" });
}
