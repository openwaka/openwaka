import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { changeInboxSender } from "@/lib/api/workspace-inbox";

export async function DELETE(request: Request, { params }: { params: Promise<{ orgId: string; senderId: string }> }) {
  const { orgId, senderId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await changeInboxSender(ctx.actor, { action: "remove", target: { senderId } }, "web"));
}
