import { z } from "zod";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { captureConversion } from "@/lib/analytics/server";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { asaasConnection, checkAsaasKey, removeAsaas, saveAsaas, setAsaasLimit, type AsaasConnection } from "@/lib/asaas/connection";
import { brlDecimal, parseBrl } from "@/lib/asaas/money";
import { isAsaasPixEnabled } from "@/lib/feature-flags";

type Params = { params: Promise<{ orgId: string }> };

/** Null means the default limit. */
const maxCharge = z.string().refine(value => parseBrl(value) !== null).transform(value => parseBrl(value)!).nullable();
const connectBody = z.object({ environment: z.enum(["sandbox", "production"]), key: z.string().trim().min(1).max(500), maxCharge }).strict();
const limitBody = z.object({ maxCharge }).strict();

/** The key never leaves the server again. */
const view = (connection: AsaasConnection | null) => connection && {
  environment: connection.environment, account: connection.account, maxCharge: brlDecimal(connection.maxCents), defaultMax: connection.defaultMax,
};

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const [offered, connection] = await Promise.all([isAsaasPixEnabled(orgId), asaasConnection(orgId)]);
  return json({ offered, canManage: isOrgAdminRole(ctx.actor.role), connection: view(connection) });
}

export async function PUT(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await isAsaasPixEnabled(orgId)) return json({ error: "not_found" }, 404);
  const { userId } = ctx.actor;
  const metric = { userId, orgId, source: "web" as const };
  const attempt = { kind: "connector", provider_class: "asaas" } as const;
  captureProductEvent("waka_connection_started", metric, { ...attempt, method: "api_key", scope: "team", entry_point: "console" });
  const fail = (error: string, reason: "configuration" | "credential" | "provider") => {
    captureProductEvent("waka_connection_failed", metric, { ...attempt, phase: "submit", reason });
    return json({ error }, 400);
  };
  const parsed = connectBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("invalid_input", "configuration");
  const { environment, key, maxCharge: maxCents } = parsed.data;
  // It goes into a header, which takes no other characters.
  if (!/^[\x21-\x7e]{20,}$/.test(key)) return fail("asaas_invalid_key", "credential");
  const checked = await checkAsaasKey({ environment, key }, request.signal);
  if ("problem" in checked) return fail(checked.problem, checked.problem === "asaas_unavailable" ? "provider" : "credential");
  const before = await asaasConnection(orgId);
  const connection = await saveAsaas(ctx.actor, { environment, key, account: checked.account, maxCents });
  captureConversion("waka_connector_connected", userId, undefined, { org_id: orgId, connector: "asaas", auth: "api_key", scope: "team", reconnect: !!before });
  return json({ connection: view(connection) });
}

export async function PATCH(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsed = limitBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, 400);
  const connection = await setAsaasLimit(orgId, parsed.data.maxCharge);
  return connection ? json({ connection: view(connection) }) : json({ error: "not_found" }, 404);
}

/** Works while the flag is off, so a stored key can always be deleted. */
export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await removeAsaas(orgId)) return json({ error: "not_found" }, 404);
  captureConversion("waka_connector_disconnected", ctx.actor.userId, undefined, { org_id: orgId, connector: "asaas", scope: "team" });
  return json({ ok: true });
}
