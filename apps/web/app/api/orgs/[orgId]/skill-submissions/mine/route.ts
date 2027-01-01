import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { myPendingFiles, myPendingSubmissions } from "@/lib/api/skill-submissions";
import { pluginPreviewEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

/** The signed-in member's pending submissions, or one frozen copy by submission ID. */
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await pluginPreviewEnabled(orgId)) return json({ error: "not_found" }, 404);

  const id = new URL(request.url).searchParams.get("id");
  const result = id === null
    ? { submissions: await myPendingSubmissions(ctx.actor) }
    : await myPendingFiles(ctx.actor, id, workspaceBlobStore());
  if (!result) return json({ error: "not_found" }, 404);
  if ("files" in result && !result.files) return json({ error: "unavailable" }, 503);
  // Escaping the source text can exceed the buffered response limit.
  return new Response(new Blob([JSON.stringify(result)]).stream(), {
    headers: { "content-type": "application/json", "cache-control": "private, no-store" },
  });
}
