import type { MemberDepartment } from "@/lib/api/member-department";
import { fetchOrgMembers } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import { loadMemberChatApps, type MemberChatAppsRow } from "@/lib/member-chat-apps";

export type MemberRow = { id: string; userId: string; role: string; createdAt: string | Date; user: { name: string; email: string } } & Partial<MemberDepartment>;
export type InvitationRow = {
  id: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: string | Date;
  inviterId?: string | null;
};
export type MembersData = { members: MemberRow[]; invitations: InvitationRow[]; chatApps: Map<string, MemberChatAppsRow> | null };

/**
 * Load members and, for admins, pending invitations. Throw on a member read failure so the Members page can show
 * its sync error.
 * GET /api/orgs/{orgId}/members avoids Better Auth's default limit of 100 members.
 */
export async function fetchMembers(organizationId: string, isAdmin: boolean): Promise<MembersData> {
  const [listed, pending, chatApps] = await Promise.all([
    fetchOrgMembers(organizationId),
    isAdmin ? authClient.organization.listInvitations({ query: { organizationId } }) : null,
    // Leave just the chat apps column empty if its data cannot be read.
    loadMemberChatApps(organizationId),
  ]);
  if (listed.status !== 200 || !Array.isArray(listed.body.members)) throw new Error("members_unavailable");
  const invitations = ((pending?.data ?? []) as InvitationRow[]).filter((row) => row.status === "pending");
  return {
    members: listed.body.members as MemberRow[],
    invitations,
    chatApps: chatApps ? new Map(chatApps.map((row) => [row.userId, row])) : null,
  };
}
