import { parseServiceId, readApiKey, readConnectionTarget, saveCatalogApiKey } from "@/lib/api/catalog-connection";
import { connectEntry, json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; service: string }> };

export async function POST(request: Request, { params }: Params) {
  const { orgId, service } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsedService = parseServiceId(service);
  if (!parsedService) return json({ error: "invalid_input" }, 400);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const credential = readApiKey(body);
  const target = readConnectionTarget(body);
  if (!credential || !target.ok) return json({ error: "invalid_input" }, 400);
  const result = await saveCatalogApiKey(ctx.actor, parsedService, { ...credential, ...target }, { fromApp: connectEntry(request) === "app" });
  if (!result.ok) return json({ error: result.error, detail: result.detail }, result.status);
  return json({ status: result.status, connectionId: result.connectionId, label: result.label, externalName: result.externalName });
}
