import { parseServiceId, readConnectionTarget, saveCatalogCustom } from "@/lib/api/catalog-connection";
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
  const values = readValues(body);
  const target = readConnectionTarget(body);
  if (!values || !target.ok) return json({ error: "invalid_input" }, 400);
  const result = await saveCatalogCustom(ctx.actor, parsedService, values, target, connectEntry(request));
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ status: result.status, connectionId: result.connectionId, label: result.label, externalName: result.externalName });
}

function readValues(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!row.values || typeof row.values !== "object" || Array.isArray(row.values)) return null;
  const values: Record<string, string> = {};
  for (const [key, item] of Object.entries(row.values)) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) return null;
    if (typeof item !== "string" || item.length > 4096) return null;
    values[key] = item;
  }
  return Object.keys(values).length > 0 ? values : null;
}
