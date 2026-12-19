import { captureProductEvent } from "@/lib/analytics/product-server";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { deleteSkillForOrg, getSkillForOrg, setSkillEnabledForOrg } from "@/lib/api/skills-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; name: string }> };

/** One skill: the body of SKILL.md, every file of the folder, and how often Waka has read it. */
export async function GET(request: Request, { params }: Params) {
  const { orgId, name } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const blobs = workspaceBlobStore();
  const skill = await getSkillForOrg(ctx.actor, name, blobs);
  if (!skill) return json({ error: "not_found" }, 404);
  return json(skill);
}

/** Deletes a skill folder for an admin. */
export async function DELETE(request: Request, { params }: Params) {
  const { orgId, name } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const deleted = await deleteSkillForOrg(ctx.actor, name, workspaceBlobStore());
  if (!deleted.ok) return json({ error: deleted.error }, deleted.status);
  captureProductEvent("waka_skill_state_changed", { userId: ctx.actor.userId, orgId }, { action: "delete", source_kind: "team" });
  return json({ ok: true });
}

/** Turns a skill on or off for an admin. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId, name } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const body = (await request.json().catch(() => null)) as { enabled?: unknown } | null;
  if (typeof body?.enabled !== "boolean") return json({ error: "invalid_input" }, 400);
  const updated = await setSkillEnabledForOrg(ctx.actor, name, body.enabled, workspaceBlobStore());
  if (!updated.ok) return json({ error: updated.error }, updated.status);
  if (updated.changed) captureProductEvent("waka_skill_state_changed", { userId: ctx.actor.userId, orgId }, { action: updated.enabled ? "enable" : "disable", source_kind: "team" });
  return json({ enabled: updated.enabled });
}
