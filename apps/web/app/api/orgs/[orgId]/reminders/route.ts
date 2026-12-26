import { createReminderForOrg, listRemindersForOrg } from "@/lib/api/reminders-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { NewTask, TaskList } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await listRemindersForOrg(ctx.actor) satisfies TaskList);
}

/** Create a task for the caller's own web chat, their linked chat app or Slack DM (`platform`), or a Slack channel (`platform: "slack"`, `channelId`). */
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
  const { reminder, firstResultSent } = result;
  return json({ reminder, firstResultSent } satisfies NewTask, 201);
}
