import { db } from "@waka/db";
import { z } from "zod";

import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { inviteSlackPeople, slackPeople } from "@/lib/api/slack-invitations";
import { slackConnectionForTeam } from "@/lib/slack-connection";

export const maxDuration = 60;

type Params = { params: Promise<{ orgId: string }> };
const selection = z.object({ ids: z.array(z.string().regex(/^[UW][A-Z0-9]{2,32}$/)).min(1).max(100) });
const STATUS_OF: Record<string, number> = { slack_missing_scope: 409, slack_unavailable: 502 };

async function admin(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const row = await db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { slackTeamId: true } });
  const connection = await slackConnectionForTeam(row?.slackTeamId, true);
  if (connection?.organizationId !== orgId) return json({ error: "slack_not_connected" }, 404);
  return { userId: ctx.actor.userId, connection };
}

const answer = (result: object) => json(result, "error" in result ? STATUS_OF[String(result.error)] : 200);

/** With `?groups` also who is in the workspace's smaller channels. */
export async function GET(request: Request, params: Params) {
  const inviter = await admin(request, params);
  return inviter instanceof Response ? inviter : answer(await slackPeople(inviter, new URL(request.url).searchParams.has("groups")));
}

/** Body: `{ ids }`, up to 100 Slack user IDs. Waka sends each of them one DM on the admin's behalf: an invitation, or a reminder of it. */
export async function POST(request: Request, params: Params) {
  const inviter = await admin(request, params);
  if (inviter instanceof Response) return inviter;
  const parsed = selection.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_people" }, 400);
  return answer(await inviteSlackPeople(inviter, parsed.data.ids));
}
