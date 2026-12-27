import { db, listConnectionAccounts } from "@waka/db";
import { aisaApiConfigFromEnv } from "@/agent/lib/aisa-api";
import { aisaTurnLimitMicros } from "@/lib/aisa-limit";
import { creditPricing } from "@/lib/aisa-price";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { serviceAccounts } from "@/lib/api/service-tools";
import { isUnifiedIntegrationsEnabled } from "@/lib/feature-flags";
import { mcpReady } from "@/lib/mcp-oauth-lock";

/** The page waits for this list, so a slow AIsa counts as unavailable instead of holding it. */
const SERVICE_TIMEOUT_MS = 10_000;

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await isUnifiedIntegrationsEnabled(orgId)) return json({ error: "not_found" }, 404);
  const where = { organizationId: orgId };
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(SERVICE_TIMEOUT_MS)]);
  const [apps, servers, apis, social, ads] = await Promise.all([
    listConnectionAccounts(orgId, undefined, ctx.actor.userId),
    db.query.mcpServer.findMany({ where, columns: { id: true, name: true, enabled: true, oauthCiphertext: true } }),
    db.query.customApi.findMany({ where, columns: { id: true, name: true, enabled: true, credentialsSealed: true } }),
    serviceAccounts(orgId, "social", signal).catch(() => null),
    serviceAccounts(orgId, "ads", signal).catch(() => null),
  ]);
  const accounts = [
    ...apps.filter(a => a.provider !== "aisa").map(a => ({
      source: "oomol", service: a.provider, targetId: a.id, label: a.label, scope: a.scope, status: a.status,
      accessScope: a.accessScope, sharedBy: a.sharedBy, connectedBy: a.connectedByUserId,
    })),
    ...social ?? [], ...ads ?? [],
    ...servers.map(a => ({ source: "mcp", targetId: a.id, label: a.name, scope: "team",
      status: !a.enabled ? "disabled" : mcpReady(a) ? "active" : "sign_in_required" })),
    ...apis.map(a => ({ source: "custom_api", targetId: a.id, label: a.name, scope: "team",
      status: !a.enabled ? "disabled" : a.credentialsSealed ? "active" : "setup_required" })),
    { source: "aisa_data", targetId: "aisa", label: "AIsa", scope: "team", status: aisaApiConfigFromEnv() ? "active" : "disabled" },
  ];
  return json({
    accounts, canManage: isOrgAdminRole(ctx.actor.role), aisaTurnLimitMicros: aisaTurnLimitMicros(), aisaPricing: creditPricing(),
    unavailable: [...(social ? [] : ["social"]), ...(ads ? [] : ["ads"])],
  });
}
