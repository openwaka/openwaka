import { confirmMemberDepartment } from "@/lib/api/member-department";
import { json, requireOrgAdmin } from "@/lib/api/org-context";

type Params = { params: Promise<{ orgId: string; memberId: string }> };

/** Admins confirm the department a member chose, or take that back. Until then it opens no accounts. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId, memberId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const saved = await confirmMemberDepartment(ctx.actor, memberId, await request.json().catch(() => null));
  return saved.ok ? json({ department: saved.department, departmentWaiting: saved.departmentWaiting }) : json({ error: saved.error }, saved.status);
}
