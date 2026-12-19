import { captureProductEvent } from "@/lib/analytics/product-server";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { exportSkillForOrg } from "@/lib/api/skills-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; name: string }> };

/** `<name>.zip` holding the skill's folder under `<name>/`, for any member. Bytes, paths and executable bits are as stored. */
export async function GET(request: Request, { params }: Params) {
  const { orgId, name } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const blobs = workspaceBlobStore();
  const exported = await exportSkillForOrg(ctx.actor, name, blobs);
  if (!exported.ok) return json({ error: exported.error, ...(exported.reason ? { reason: exported.reason } : {}) }, exported.status);
  captureProductEvent("waka_skill_exported", { userId: ctx.actor.userId, orgId }, { source_kind: "team", format: "zip" });
  // A skill can hold several MB; streaming avoids Vercel's 4.5MB buffered-response limit.
  return new Response(new Blob([exported.bytes as Uint8Array<ArrayBuffer>]).stream(), {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${exported.filename}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
