import { z } from "zod";

import { changeActivityItem, getActivity } from "@/lib/api/activity-api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { Waiting } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** What waits for the signed-in member: approvals, goal questions and runs of their own tasks. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  // Tabs opened before the page kept a history read these three lists in the menu of every page. Remove them in the next release.
  return json({ ...await getActivity(ctx.actor) satisfies Waiting, approvals: [], goals: [], runs: [] });
}

const change = z.strictObject({ id: z.string().min(1).max(100), change: z.enum(["seen", "dismiss", "remove", "undo"]) });

/** Body: { id, change }. Changes one of the member's own items for them alone. The request itself stays as it is. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const input = change.safeParse(await request.json().catch(() => null));
  if (!input.success) return json({ error: "invalid_input" }, 400);
  if (!await changeActivityItem(ctx.actor, input.data.id, input.data.change)) return json({ error: "not_found" }, 404);
  return json({ ok: true });
}
