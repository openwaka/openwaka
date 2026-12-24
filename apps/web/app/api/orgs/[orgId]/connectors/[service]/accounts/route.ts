import { listServiceAccounts, parseServiceId } from "@/lib/api/catalog-connection";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { requestLocale } from "@/lib/locale";
import type { ConnectorDetail } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; service: string }> };

/** List accounts for a service. Team members can also view them. */
export async function GET(request: Request, { params }: Params) {
  const { orgId, service } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsedService = parseServiceId(service);
  if (!parsedService) return json({ error: "invalid_input" }, 400);
  const result = await listServiceAccounts(ctx.actor, parsedService, requestLocale(request.headers) ?? "en");
  if ("ok" in result) return json({ error: result.error }, result.status);
  return json(result satisfies ConnectorDetail);
}
