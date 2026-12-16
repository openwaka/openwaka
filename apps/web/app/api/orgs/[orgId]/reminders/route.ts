import { createReminderForOrg, listRemindersForOrg } from "@/lib/api/reminders-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { captureConversion } from "@/lib/analytics/server";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await listRemindersForOrg(ctx.actor));
}

/** Create a task for the caller's own web chat or linked WhatsApp conversation. */
export async function POST(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const result = await createReminderForOrg(ctx.actor, body);
  if (!result.ok) return json({ error: result.error }, 400);
  captureConversion("waka_scheduled_task_created", ctx.actor.userId, undefined, { org_id: ctx.actor.organizationId });
  return json({ reminder: result.reminder }, 201);
}
