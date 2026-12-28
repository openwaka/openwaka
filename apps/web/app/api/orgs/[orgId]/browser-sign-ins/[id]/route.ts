import { captureProductEvent } from "@/lib/analytics/product-server";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { removeBrowserSignIn } from "@/lib/browser-sign-in";

type Params = { params: Promise<{ orgId: string; id: string }> };

export async function DELETE(request: Request, { params }: Params) {
  const { orgId, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await removeBrowserSignIn(ctx.actor, id)) return json({ error: "not_found" }, 404);
  captureProductEvent("waka_browser_sign_in_changed", { orgId, userId: ctx.actor.userId }, { action: "removed" });
  return json({ ok: true });
}
