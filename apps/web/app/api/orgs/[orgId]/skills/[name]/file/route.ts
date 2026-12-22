import { captureProductEvent } from "@/lib/analytics/product-server";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isTextContent, readSkillFileForOrg, saveSkillFileForOrg } from "@/lib/api/skills-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; name: string }> };

/**
 * One file of the skill folder (?path=scripts/run), for any member. The path must be one of the folder's listed files;
 * any other path is 404. Text is returned as text/plain; binary content, or download=1, is an attachment.
 * The `etag` header is the token PUT takes back to save the file only if nobody changed it meanwhile.
 */
export async function GET(request: Request, { params }: Params) {
  const { orgId, name } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const url = new URL(request.url);
  const path = url.searchParams.get("path");
  if (!path) return json({ error: "invalid_input" }, 400);
  const blobs = workspaceBlobStore();
  const file = await readSkillFileForOrg(ctx.actor, name, path, blobs);
  if (!file) return json({ error: "not_found" }, 404);
  const text = isTextContent(file.bytes);
  const filename = file.path.split("/").pop() ?? file.path;
  const headers: Record<string, string> = {
    "content-type": text ? "text/plain; charset=utf-8" : "application/octet-stream",
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
    ...(file.etag ? { etag: file.etag } : {}),
  };
  if (!text || url.searchParams.get("download") === "1") {
    const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
    headers["content-disposition"] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
  }
  return new Response(Buffer.from(file.bytes), { status: 200, headers });
}

/**
 * Saves the text of one file of the folder: an admin, body `{ content, etag }` (the etag GET sent), the path one of the folder's
 * listed files (it never creates one), a text file. 200 `{ etag }` is the new etag; 409 `conflict` means the file changed
 * since, and nothing was written. 400 `invalid_skill_file` carries the validator's `reason` for a `SKILL.md` that would
 * no longer be a skill; 413 `too_large`; 404 `not_found`.
 */
export async function PUT(request: Request, { params }: Params) {
  const { orgId, name } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const path = new URL(request.url).searchParams.get("path");
  const body = (await request.json().catch(() => null)) as { content?: unknown; etag?: unknown } | null;
  if (!path || !body || typeof body.content !== "string" || typeof body.etag !== "string" || !body.etag) return json({ error: "invalid_input" }, 400);
  const blobs = workspaceBlobStore();
  const saved = await saveSkillFileForOrg(ctx.actor, name, path, { content: body.content, etag: body.etag }, blobs);
  if (!saved.ok) return json({ error: saved.error, ...(saved.reason ? { reason: saved.reason } : {}) }, saved.status);
  captureProductEvent("waka_skill_state_changed", { userId: ctx.actor.userId, orgId }, { source_kind: "team", action: "save" });
  return json({ etag: saved.etag });
}
