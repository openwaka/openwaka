import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { skillSubmissionDetail } from "@/lib/api/skill-submissions";

export const dynamic = "force-dynamic";

/** One draft with everything an admin decides on. The decision itself goes to the agent (agent/channels/skill-review.ts). */
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; id: string }> }) {
  const { orgId, id } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const detail = await skillSubmissionDetail(ctx.actor, id, workspaceBlobStore());
  if (!detail) return json({ error: "not_found" }, 404);
  // The files and their changes can take several MB; streaming avoids Vercel's 4.5MB buffered-response limit.
  return new Response(new Blob([JSON.stringify(detail)]).stream(), {
    headers: { "content-type": "application/json", "cache-control": "private, no-store" },
  });
}
