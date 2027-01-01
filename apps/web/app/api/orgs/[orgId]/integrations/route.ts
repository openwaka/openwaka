import { db, listConnectionAccounts, ownApis } from "@waka/db";
import { aisaApiConfigFromEnv } from "@/agent/lib/aisa-api";
import { aisaTurnLimitMicros } from "@/lib/aisa-limit";
import { creditPricing } from "@/lib/aisa-price";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { serviceAccounts } from "@/lib/api/service-tools";
import { isMemberCustomToolsAllowed } from "@/lib/api/team-settings";
import { asaasConnection } from "@/lib/asaas/connection";
import { isAsaasPixEnabled, pluginPreviewEnabled } from "@/lib/feature-flags";
import { mcpReady } from "@/lib/mcp-oauth-lock";

/** Bound both lists, including the shared profile lookup. */
const SERVICE_TIMEOUT_MS = 10_000;

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const part = new URL(request.url).searchParams.get("part");
  if (part === "services") return json(await readServices(orgId, request.signal));
  const viewerMemberId = ctx.actor.memberId;
  const visible = viewerMemberId
    ? { organizationId: orgId, OR: [{ ownerMemberId: { isNull: true as const } }, { ownerMemberId: viewerMemberId }] }
    : { organizationId: orgId, ownerMemberId: { isNull: true as const } };
  const [apps, servers, apis, services, asaas, asaasOffered, plugins, allowMemberCustomTools] = await Promise.all([
    listConnectionAccounts(orgId, undefined, ctx.actor.userId, undefined, { department: true }),
    db.query.mcpServer.findMany({ where: { ...visible, pluginInstallationId: { isNull: true } }, columns: { id: true, name: true, ownerMemberId: true, enabled: true, oauthCiphertext: true } }),
    db.query.customApi.findMany({ where: { ...ownApis, ...visible }, columns: { id: true, name: true, ownerMemberId: true, enabled: true, credentialsSealed: true } }),
    part === "local" ? { accounts: [], unavailable: [] } : readServices(orgId, request.signal),
    asaasConnection(orgId), isAsaasPixEnabled(orgId),
    pluginPreviewEnabled(orgId).catch(() => false),
    isMemberCustomToolsAllowed(orgId),
  ]);
  const accounts = [
    ...apps.filter(a => a.provider !== "aisa").map(a => ({
      source: "oomol", service: a.provider, targetId: a.id, label: a.label, scope: a.scope, status: a.status,
      accessScope: a.accessScope, sharedBy: a.sharedBy, connectedBy: a.connectedByUserId,
    })),
    ...services.accounts,
    ...servers.map(a => {
      const personal = Boolean(a.ownerMemberId);
      return {
        source: "mcp", targetId: a.id, label: a.name, scope: personal ? "personal" : "team",
        status: !a.enabled ? "disabled" : personal && !allowMemberCustomTools ? "paused" : mcpReady(a) ? "active" : "sign_in_required",
      };
    }),
    ...apis.map(a => {
      const personal = Boolean(a.ownerMemberId);
      return {
        source: "custom_api", targetId: a.id, label: a.name, scope: personal ? "personal" : "team",
        status: !a.enabled ? "disabled" : personal && !allowMemberCustomTools ? "paused" : a.credentialsSealed ? "active" : "setup_required",
      };
    }),
    ...(asaas || asaasOffered ? [{ source: "asaas", targetId: "asaas", label: asaas?.account ?? "Asaas", scope: "team", status: asaas ? "active" : "available" }] : []),
    { source: "aisa_data", targetId: "aisa", label: "AIsa", scope: "team", status: aisaApiConfigFromEnv() ? "active" : "disabled" },
  ];
  return json({
    ...(plugins && { pluginPreview: true }),
    accounts, canManage: isOrgAdminRole(ctx.actor.role), aisaTurnLimitMicros: aisaTurnLimitMicros(), aisaPricing: creditPricing(),
    unavailable: services.unavailable,
  });
}

async function readServices(orgId: string, requestSignal: AbortSignal) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(SERVICE_TIMEOUT_MS)]);
  const [social, ads] = await Promise.all([
    serviceAccounts(orgId, "social", signal).catch(() => null),
    serviceAccounts(orgId, "ads", signal).catch(() => null),
  ]);
  return {
    accounts: [...social ?? [], ...ads ?? []],
    unavailable: [...(social ? [] : ["social"]), ...(ads ? [] : ["ads"])],
  };
}
