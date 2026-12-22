import {
  disconnectServiceAccount,
  parseServiceId,
  renameServiceAccount,
  updateServiceAccountExternalAccess,
  updateServiceAccountScope,
} from "@/lib/api/catalog-connection";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; service: string; id: string }> };

/** Account managers can rename the account. Admins can set the scope of accounts they can see. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId, service, id } = await params;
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
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_input" }, 400);
  const fields = body as Record<string, unknown>;
  if ("scope" in fields) {
    if ("label" in fields || "allowExternalChannels" in fields) return json({ error: "invalid_input" }, 400);
    const result = await updateServiceAccountScope(ctx.actor, parsedService, id, fields.scope, fields.expectedScope);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ scope: result.scope });
  }
  if ("allowExternalChannels" in fields) {
    if ("label" in fields) return json({ error: "invalid_input" }, 400);
    const result = await updateServiceAccountExternalAccess(ctx.actor, parsedService, id, fields.allowExternalChannels);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ allowExternalChannels: result.allowExternalChannels });
  }
  const result = await renameServiceAccount(ctx.actor, parsedService, id, fields.label);
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ label: result.label });
}

/** Only admins can disconnect an account. Revoke the remote account and delete its row. */
export async function DELETE(request: Request, { params }: Params) {
  const { orgId, service, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsedService = parseServiceId(service);
  if (!parsedService) return json({ error: "invalid_input" }, 400);
  const result = await disconnectServiceAccount(ctx.actor, parsedService, id);
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ status: "disconnected" });
}
