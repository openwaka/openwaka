import { listJobs } from "@/lib/api/jobs-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { JobList } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await listJobs(ctx.actor) satisfies JobList);
}
