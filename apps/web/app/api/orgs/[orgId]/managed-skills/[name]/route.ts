import { captureProductEvent } from "@/lib/analytics/product-server";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { copyManagedSkill, managedSkillNames, managedPackage, managedZip, setManagedEnabled } from "@/lib/api/managed-skills";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";

import { isTextContent } from "@/lib/api/skills-api";

type Params = { params: Promise<{ orgId: string; name: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, name } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const pkg = managedPackage(name);
  if (!pkg) return json({ error: "not_found" }, 404);
  if (new URL(request.url).searchParams.has("download")) {
    const zip = Buffer.from(managedZip(name)!);
    captureProductEvent("waka_skill_exported", { userId: ctx.actor.userId, orgId }, { source_kind: "managed", format: "zip" });
    return new Response(new Blob([zip]), { headers: {
      "content-type": "application/zip", "content-disposition": 'attachment; filename="' + name + '.zip"',
    } });
  }
  const path = new URL(request.url).searchParams.get("file");
  if (path !== null) {
    if (!Object.hasOwn(pkg.files, path)) return json({ error: "not_found" }, 404);
    const bytes = Buffer.from(pkg.files[path]!, "base64");
    return new Response(bytes, { headers: { "content-type": isTextContent(bytes) ? "text/plain; charset=utf-8" : "application/octet-stream", "x-content-type-options": "nosniff" } });
  }
  return json({ name, description: pkg.description, instructions: pkg.body, ignoredFields: pkg.ignoredFields, connectors: pkg.connectors, files: Object.keys(pkg.files) });
}

export async function POST(request: Request, { params }: Params) {
  const { orgId, name } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!managedSkillNames.includes(name)) return json({ error: "not_found" }, 404);
  const input = await request.json().catch(() => null);
  const blobs = workspaceBlobStore();
  if (typeof input?.enabled === "boolean") {
    const ok = await setManagedEnabled(blobs.objects(), orgId, name, input.enabled);
    if (ok === "changed") captureProductEvent("waka_skill_state_changed", { userId: ctx.actor.userId, orgId }, { action: input.enabled ? "enable" : "disable", source_kind: "managed" });
    return ok ? json({ enabled: input.enabled }) : json({ error: "conflict" }, 409);
  }
  if (typeof input?.target !== "string") return json({ error: "invalid_input" }, 400);
  const copy = await copyManagedSkill(ctx.actor, blobs, name, input.target);
  if (!copy) return json({ error: "invalid_input" }, 400);
  if (copy.ok) captureProductEvent("waka_skill_state_changed", { userId: ctx.actor.userId, orgId }, { action: "copy", source_kind: "managed" });
  return copy.ok ? json(copy.result) : json({ error: copy.error, reason: copy.reason }, copy.status);
}
