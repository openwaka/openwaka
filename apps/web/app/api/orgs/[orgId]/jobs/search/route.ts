import { searchJobs } from "@/lib/api/jobs-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { JobSearch } from "@waka/protocol/api";
import { z } from "zod";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

const input = z.object({ q: z.string() });

/** Finds the member's conversations. The words are in the body, because hosts and proxies log the address of a request. */
export async function POST(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const { data } = input.safeParse(await request.json().catch(() => null));
  const found = data ? await searchJobs(ctx.actor, data.q) : null;
  return found ? json(found satisfies JobSearch) : json({ error: "invalid_input" }, 400);
}
