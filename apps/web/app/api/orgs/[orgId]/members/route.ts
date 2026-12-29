import { json, requireOrgMember } from "@/lib/api/org-context";
import { listOrgMembers } from "@/lib/api/team-api";
import type { MemberList } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** The members page rows. Any member can read it. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await listOrgMembers(ctx.actor) satisfies MemberList);
}
