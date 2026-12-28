import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { skillSubmissionZip } from "@/lib/api/skill-submissions";

export const dynamic = "force-dynamic";

/** The submitted files as a ZIP, for an admin who reads them outside Waka. */
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; id: string }> }) {
  const { orgId, id } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const zip = await skillSubmissionZip(orgId, id, workspaceBlobStore());
  if (!zip) return json({ error: "not_found" }, 404);
  return new Response(new Blob([zip.bytes as Uint8Array<ArrayBuffer>]).stream(), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${zip.filename}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
