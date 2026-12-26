import { json, requireOrgMember } from "@/lib/api/org-context";
import { listTaskApprovals } from "@/lib/api/task-approvals";
import { requestLocale } from "@/lib/locale";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; reminderId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, reminderId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const approvals = await listTaskApprovals(ctx.actor, reminderId, requestLocale(request.headers) ?? "en");
  return approvals ? json({ approvals }) : json({ error: "not_found" }, 404);
}
