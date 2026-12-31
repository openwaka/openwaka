import { listChannelGoals, listGoalsForMember, listTeamGoals } from "@/lib/api/goals-api";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import type { GoalList } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/**
 * The signed-in member's goals and web goals shared with the team. `?scope=channels` has the goals others have in Slack
 * channels this member can open, and `?scope=team` the whole team's, for admins only.
 */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const scope = new URL(request.url).searchParams.get("scope");
  const ctx = await (scope === "team" ? requireOrgAdmin : requireOrgMember)(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (scope === "team") return json(await listTeamGoals(ctx.actor));
  if (scope === "channels") return json(await listChannelGoals(ctx.actor));
  return json(await listGoalsForMember(ctx.actor) satisfies GoalList);
}
