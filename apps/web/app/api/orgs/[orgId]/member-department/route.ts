import { readMemberDepartment, saveMemberDepartment } from "@/lib/api/member-department";
import { json, requireOrgMember } from "@/lib/api/org-context";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const found = await readMemberDepartment(ctx.actor);
  return found ? json(found) : json({ error: "not_found" }, 404);
}

export async function PATCH(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const saved = await saveMemberDepartment(ctx.actor, await request.json().catch(() => null));
  return saved.ok ? json({ department: saved.department, departmentWaiting: saved.departmentWaiting }) : json({ error: saved.error }, saved.status);
}
