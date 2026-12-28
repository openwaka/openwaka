import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { pendingSkillSubmissions } from "@/lib/api/skill-submissions";

export const dynamic = "force-dynamic";

/** The members' skill drafts waiting for an admin. */
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const response = json({ submissions: await pendingSkillSubmissions(orgId) });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
