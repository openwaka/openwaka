import { db } from "@waka/db";

import { canCreateTeam } from "../auth/team-limit";
import { isDevHeaderAuthEnabled, resolveActiveOrganizationId, resolveRequestUserId } from "../auth/session-user";
import { isActivityEnabled, isSlackGoalsEnabled } from "../feature-flags";
import { setupRequired } from "./setup-required";
import { MeContextResponseSchema, type MeContextBody, type MeError, type MeOrganization } from "../contracts/me";
import type { MemberContext } from "@waka/protocol/api";

type MembershipRow = {
  organizationId: string;
  role: string;
  organization: { id: string; name: string; logo: string | null; timeZone: string | null };
};

/** Current user + active org, derived server-side (no ids in the client bundle). */
export async function resolveMeContext(
  request: Request,
): Promise<{ status: number; body: MeContextBody | MeError }> {
  const userId = await resolveRequestUserId(request);
  if (!userId) return { status: 401, body: { error: "unauthorized" } };

  const memberships = await listMemberships(userId);
  const devOrg = isDevHeaderAuthEnabled() ? process.env.WAKA_DEV_DEMO_ORG_ID?.trim() : "";
  const activeId = devOrg || await resolveActiveOrganizationId(request);
  const active = activeId ? memberships.find((row) => row.organizationId === activeId) : undefined;
  // In dev a team can be pinned without membership. For sessions, fall back to the first team the user joined.
  const chosen = active ?? (devOrg ? undefined : memberships[0]);
  return {
    status: 200,
    body: MeContextResponseSchema.parse({
      userId,
      orgId: devOrg || (chosen?.organizationId ?? null),
      role: chosen?.role ?? null,
      organizations: toOrganizations(memberships),
      canCreateTeam: await canCreateTeam(userId),
      ...(chosen && await setupRequired({ organizationId: chosen.organizationId, userId, role: chosen.role }) ? { setupRequired: true } : {}),
      // Tabs opened before these fields reject a response that has them, so only pages that ask get them.
      ...(chosen && new URL(request.url).searchParams.has("goals") && await hasGoals(chosen.organizationId, userId) ? { goals: true } : {}),
      ...(chosen && new URL(request.url).searchParams.has("activity") && await isActivityEnabled(chosen.organizationId) ? { activity: true } : {}),
      ...(new URL(request.url).searchParams.has("user")
        ? { user: await db.query.user.findFirst({ where: { id: userId }, columns: { name: true, image: true } }) } : {}),
    }) satisfies MemberContext,
  };
}

async function hasGoals(organizationId: string, userId: string): Promise<boolean> {
  const [slack, goal] = await Promise.all([
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
    db.query.reminder.findFirst({ where: { organizationId, createdByUserId: userId, capMicros: { isNotNull: true } }, columns: { id: true } }),
  ]);
  return Boolean(goal || (slack && await isSlackGoalsEnabled(organizationId)));
}

function listMemberships(userId: string): Promise<MembershipRow[]> {
  return db.query.member.findMany({
    where: { userId },
    orderBy: { createdAt: "asc", organizationId: "asc" },
    columns: { organizationId: true, role: true },
    with: { organization: { columns: { id: true, name: true, logo: true, timeZone: true } } },
  });
}

function toOrganizations(rows: MembershipRow[]): MeOrganization[] {
  return rows.map((row) => ({
    id: row.organization.id,
    name: row.organization.name,
    role: row.role,
    logo: row.organization.logo,
    timeZone: row.organization.timeZone,
  }));
}
