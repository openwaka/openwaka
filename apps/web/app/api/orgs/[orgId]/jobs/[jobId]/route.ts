import { changeJob, deleteJob, getJob } from "@/lib/api/jobs-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { Job, JobDetail } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; jobId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, jobId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const job = await getJob(ctx.actor, jobId);
  return job ? json(job satisfies JobDetail) : json({ error: "not_found" }, 404);
}

/** Renames, pins or archives the member's conversation about the job. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId, jobId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const changed = await changeJob(ctx.actor, jobId, await request.json().catch(() => null));
  return changed.ok ? json(changed.job satisfies Job) : json({ error: changed.error }, changed.error === "not_found" ? 404 : 400);
}

/** Deletes the member's conversation about the job and cancels the job's scheduled task when they manage it. The client asks first. */
export async function DELETE(request: Request, { params }: Params) {
  const { orgId, jobId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const deleted = await deleteJob(ctx.actor, jobId);
  return deleted.ok ? json({ ok: true }) : json({ error: deleted.error }, deleted.error === "forbidden" ? 403 : 404);
}
