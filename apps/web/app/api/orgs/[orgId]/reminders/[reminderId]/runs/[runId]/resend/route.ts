import { resendResult } from "@/agent/lib/resend-result";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { Resent } from "@waka/protocol/api";

type Params = { params: Promise<{ orgId: string; reminderId: string; runId: string }> };

export async function POST(request: Request, { params }: Params) {
  const { orgId, reminderId, runId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await resendResult(ctx.actor, reminderId, runId);
  if (result.ok) return json(result satisfies Resent);
  return json({ error: result.error }, result.error === "not_found" ? 404 : result.error === "forbidden" ? 403 : 409);
}
