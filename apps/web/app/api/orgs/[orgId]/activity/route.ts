import { z } from "zod";

import { getActivity } from "@/lib/api/activity-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { dismissRun } from "@/lib/api/reminders-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** What waits for the signed-in member: approvals, goal questions and runs of their own tasks. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await getActivity(ctx.actor));
}

const change = z.strictObject({ runId: z.string().min(1).max(100), dismissed: z.boolean() });

/** Body: { runId, dismissed }. Hides one run of the member's own task, or shows it again. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const input = change.safeParse(await request.json().catch(() => null));
  if (!input.success) return json({ error: "invalid_input" }, 400);
  if (!await dismissRun(ctx.actor, input.data.runId, input.data.dismissed)) return json({ error: "not_found" }, 404);
  return json({ ok: true });
}
