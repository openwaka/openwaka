import { and, eq, isNotNull } from "drizzle-orm";
import { db, memberPhotoUrl, tables } from "@waka/db";

import { canCreateTeam } from "../auth/team-limit";
import { isDevHeaderAuthEnabled, resolveActiveOrganizationId, resolveRequestUserId } from "../auth/session-user";
import { isActivityEnabled, isSlackGoalsEnabled, isUnifiedGoalsEnabled, isWebGoalsEnabled, pluginPreviewEnabled } from "../feature-flags";
import { appleKey } from "../push";
import { setupRequired } from "./setup-required";
import { MeContextResponseSchema, type MeContextBody, type MeError, type MeOrganization } from "../contracts/me";
import type { MemberContext } from "@waka/protocol/api";

type MembershipRow = {
  id: string;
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
  const params = new URL(request.url).searchParams;
  const [goals, activity, unifiedGoals, pluginPreview] = await Promise.all([
    chosen && params.has("goals") && hasGoals(chosen, userId),
    chosen && params.has("activity") && isActivityEnabled(chosen.organizationId),
    chosen && params.has("unifiedGoals") && isUnifiedGoalsEnabled(chosen.organizationId),
    chosen && params.has("pluginPreview") && pluginPreviewEnabled(chosen.organizationId).catch(() => false),
  ]);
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
      ...(goals ? { goals: true } : {}),
      ...(activity ? { activity: true } : {}),
      ...(unifiedGoals ? { unifiedGoals: true } : {}),
      ...(pluginPreview ? { pluginPreview: true } : {}),
      ...(params.has("user")
        ? { user: await readUser(userId), ...(appleKey() && { push: true }) } : {}),
    }) satisfies MemberContext,
  };
}

async function readUser(id: string) {
  const user = await db.query.user.findFirst({ where: { id }, columns: { name: true, image: true } });
  return user && { name: user.name, image: memberPhotoUrl(id, user.image) };
}

async function hasGoals({ organizationId, id }: MembershipRow, userId: string): Promise<boolean> {
  const { chatParticipant, reminder } = tables;
  const [slack, web, unified, goal, joined] = await Promise.all([
    isSlackGoalsEnabled(organizationId), isWebGoalsEnabled(organizationId), isUnifiedGoalsEnabled(organizationId),
    db.query.reminder.findFirst({ where: { organizationId, capMicros: { isNotNull: true },
      OR: [{ createdByUserId: userId, chat: { threadRootId: id } }, { visibility: "org", chat: { platform: "web" } }] }, columns: { id: true } }),
    db.select({ id: reminder.id }).from(chatParticipant).innerJoin(reminder, eq(reminder.chatId, chatParticipant.chatId))
      .where(and(eq(chatParticipant.organizationId, organizationId), eq(chatParticipant.memberId, id), isNotNull(reminder.capMicros))).limit(1),
  ]);
  return Boolean(goal || slack || web || unified || joined.length);
}

function listMemberships(userId: string): Promise<MembershipRow[]> {
  return db.query.member.findMany({
    where: { userId },
    orderBy: { createdAt: "asc", organizationId: "asc" },
    columns: { id: true, organizationId: true, role: true },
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
