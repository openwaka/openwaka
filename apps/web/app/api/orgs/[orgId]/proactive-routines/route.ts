import { json, requireOrgMember } from "@/lib/api/org-context";
import { routinesView } from "@/lib/api/proactive-routines";
import { requestLocale } from "@/lib/locale";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const view = await routinesView(ctx.actor, requestLocale(request.headers) ?? "en");
  return view ? json(view) : json({ error: "not_found" }, 404);
}
