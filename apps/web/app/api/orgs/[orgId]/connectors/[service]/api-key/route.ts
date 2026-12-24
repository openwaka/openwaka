import { parseServiceId, readConnectionTarget, saveCatalogApiKey } from "@/lib/api/catalog-connection";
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
  const result = await saveCatalogApiKey(ctx.actor, parsedService, { ...credential, ...target }, connectEntry(request));
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ status: result.status, connectionId: result.connectionId, label: result.label, externalName: result.externalName });
}

function readApiKey(value: unknown): { apiKey: string; extra?: Record<string, string> } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.apiKey !== "string" || row.apiKey.length === 0 || row.apiKey.length > 4096) return null;
  if (row.extra === undefined) return { apiKey: row.apiKey };
  const extra = readStringMap(row.extra);
  if (!extra) return null;
  return { apiKey: row.apiKey, extra };
}

function readStringMap(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const extra: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) return null;
    if (typeof item !== "string" || item.length > 4096) return null;
    if (item.length > 0) extra[key] = item;
  }
  return extra;
}
