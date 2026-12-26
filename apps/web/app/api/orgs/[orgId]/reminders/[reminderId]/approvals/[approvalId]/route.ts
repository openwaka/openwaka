import { json, requireOrgMember } from "@/lib/api/org-context";
import { revokeTaskApproval } from "@/lib/api/task-approvals";

type Params = { params: Promise<{ orgId: string; reminderId: string; approvalId: string }> };

export async function DELETE(request: Request, { params }: Params) {
  const { orgId, reminderId, approvalId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await revokeTaskApproval(ctx.actor, reminderId, approvalId);
  return result === "revoked" ? json({ ok: true }) : json({ error: result }, result === "forbidden" ? 403 : 404);
}
