import { listConnectorCatalog } from "@/lib/api/catalog-connection";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { ConnectorCatalog } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await listConnectorCatalog(ctx.actor);
  if ("ok" in result) return json({ error: result.error }, result.status);
  return json(result satisfies ConnectorCatalog);
}
