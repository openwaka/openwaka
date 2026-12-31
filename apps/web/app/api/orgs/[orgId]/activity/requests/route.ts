import { listActivityRequests } from "@/lib/api/doc-access-requests";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { DocRequests } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** Incoming and outgoing team requests for the signed-in member in this team. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await listActivityRequests(ctx.actor) satisfies DocRequests);
}
