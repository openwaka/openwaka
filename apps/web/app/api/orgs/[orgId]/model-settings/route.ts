import { readModelSettings, saveModelSettings } from "@/lib/api/model-settings";
import { json, requireOrgMember, type OrgActor } from "@/lib/api/org-context";

type Params = { params: Promise<{ orgId: string }> };

async function settings(actor: OrgActor) {
  const found = await readModelSettings(actor);
  return found ? json(found) : json({ error: "not_found" }, 404);
}

export async function GET(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  return ctx.ok ? settings(ctx.actor) : json({ error: ctx.error }, ctx.status);
}

export async function PATCH(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const saved = await saveModelSettings(ctx.actor, await request.json().catch(() => null));
  return saved.ok ? settings(ctx.actor) : json({ error: saved.error }, saved.status);
}
