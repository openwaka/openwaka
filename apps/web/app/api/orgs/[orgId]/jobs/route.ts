import { listJobs, searchJobs } from "@/lib/api/jobs-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { JobList, JobSearch } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const { searchParams } = new URL(request.url), query = searchParams.get("q");
  if (query === null) return json(await listJobs(ctx.actor, { archived: searchParams.get("archived") === "1" }) satisfies JobList);
  // Clients installed before `POST /jobs/search` still search here, with the words in the address. The console does not, so
  // this can go once the host's request logs show no more `?q=` for this route.
  const found = await searchJobs(ctx.actor, query);
  return found ? json(found satisfies JobSearch) : json({ error: "invalid_input" }, 400);
}
