import { json, requireOrgMember } from "@/lib/api/org-context";
import { workspaceInboxStatus } from "@/lib/api/workspace-inbox";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await workspaceInboxStatus(ctx.actor));
}
