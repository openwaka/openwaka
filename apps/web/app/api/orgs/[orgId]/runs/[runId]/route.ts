import { continuableRun } from "@/lib/api/continue-run";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; runId: string }> };

/** The stopped run the signed-in creator is about to continue in Web chat. The same 404 for any other run. */
export async function GET(request: Request, { params }: Params) {
  const { orgId, runId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const run = await continuableRun(ctx.actor, runId);
  if (!run) return json({ error: "not_found" }, 404);
  return json({ title: run.title, continuedAt: run.continued?.at ?? null });
}
