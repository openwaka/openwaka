import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { docFailure, docJson, docSitePreviewDiscardResponse, docSitePreviewPromoteResponse } from "@/lib/api/docs-api";
import { requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";
type Params = { params: Promise<{ orgId: string; docId: string }> };

export async function POST(request: Request, { params }: Params) {
  try {
    const { orgId, docId } = await params;
    const ctx = await requireOrgMember(request, orgId);
    if (!ctx.ok) return docJson({ error: ctx.error }, ctx.status);
    return await docSitePreviewPromoteResponse(ctx.actor, docId, await request.json().catch(() => null), workspaceBlobStore());
  } catch (error) {
    return docFailure(error);
  }
}

export async function DELETE(request: Request, { params }: Params) {
  try {
    const { orgId, docId } = await params;
    const ctx = await requireOrgMember(request, orgId);
    if (!ctx.ok) return docJson({ error: ctx.error }, ctx.status);
    return await docSitePreviewDiscardResponse(ctx.actor, docId, workspaceBlobStore());
  } catch (error) {
    return docFailure(error);
  }
}
