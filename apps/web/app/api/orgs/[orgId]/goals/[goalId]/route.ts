import { after } from "next/server";
import { changeGoalForMember, getGoalForMember } from "@/lib/api/goals-api";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; goalId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId, goalId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const goal = await getGoalForMember(ctx.actor, goalId);
  if (!goal) return json({ error: "not_found" }, 404);
  return json({ goal });
}

const STATUS_OF: Record<string, number> = { not_found: 404, conflict: 409 };

/** Body: { action: "pause" | "complete" | "resume" | "reopen" | "stop" }, a cap, people or visibility change, or a step of a handover. */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId, goalId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const result = await changeGoalForMember(ctx.actor, goalId, body, after);
  if (!result.ok) return json({ error: result.error }, STATUS_OF[result.error] ?? 400);
  return json(result, result.pending ? 202 : 200);
}
