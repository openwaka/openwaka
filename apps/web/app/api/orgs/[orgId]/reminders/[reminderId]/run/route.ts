import { runReminderNowForOrg } from "@/lib/api/reminders-api";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; reminderId: string }> };

export async function POST(request: Request, { params }: Params) {
  const { orgId, reminderId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await runReminderNowForOrg(ctx.actor, reminderId);
  if (!result.ok) return json({ error: result.error }, result.error === "not_found" ? 404 : result.error === "forbidden" ? 403 : 400);
  return json(result, result.reused ? 200 : 201);
}
