import { cancelReminderForOrg, getReminderDetailForOrg, updateReminderForOrg } from "@/lib/api/reminders-api";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; reminderId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, reminderId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const reminder = await getReminderDetailForOrg(ctx.actor, reminderId, new URL(request.url).searchParams.get("run"));
  if (!reminder) return json({ error: "not_found" }, 404);
  return json({ reminder });
}

const STATUS_OF: Record<string, number> = { not_found: 404, forbidden: 403 };

/** Body: { title?, instruction?, schedule?, status?: "active" | "paused", chatId?: string | null, visibility?: "org" | "personal" }. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId, reminderId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const result = await updateReminderForOrg(ctx.actor, reminderId, body);
  if (!result.ok) return json({ error: result.error }, STATUS_OF[result.error] ?? 400);
  return json({ reminder: result.reminder });
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId, reminderId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const cancelled = await cancelReminderForOrg(ctx.actor, reminderId);
  if (!cancelled.ok) return json({ error: cancelled.error }, STATUS_OF[cancelled.error] ?? 400);
  return json({ reminder: cancelled.reminder });
}
