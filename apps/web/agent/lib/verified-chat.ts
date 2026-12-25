import { db } from "@waka/db";

import type { OrgActor } from "../../lib/api/org-context";
import { chatAudience, teamAudience } from "./chat-audience";
import { privateChatUrl } from "./private-chat";
import { memberScope, requireMember, type MemberAuth } from "./tool-support";

/** The member behind an interactive chat that only this team can read. Null in scheduled runs, external and unverified rooms. */
export async function verifiedChat(auth: MemberAuth, audience = () => chatAudience(auth)) {
  const attrs = auth.current?.attributes;
  const scope = memberScope(auth);
  if (!scope?.memberId || !scope.userId || attrs?.eventRunId || attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId) return null;
  if (!await requireMember(auth).catch(() => null)) return null;
  const room = await audience();
  if (!room.teamAllowed || !teamAudience(room.audience)) return null;
  return { organizationId: scope.orgId, userId: scope.userId, id: scope.memberId, sharedRoom: room.audience !== "direct", groupDm: room.isGroupDm === true };
}

/** The same member with their current role, as the page's services expect an actor. */
export async function settingsActor(auth: MemberAuth): Promise<OrgActor & { memberId: string; role: string; sharedRoom: boolean; groupDm: boolean; privateChatUrl?: string | null }> {
  const chat = await verifiedChat(auth);
  if (!chat) throw new Error("Settings can only be used in a verified internal chat.");
  const { organizationId, userId, id, sharedRoom, groupDm } = chat;
  const member = await db.query.member.findFirst({ where: { id, organizationId, userId }, columns: { role: true } });
  if (!member) throw new Error("A current team member is required.");
  return { organizationId, userId, memberId: id, role: member.role, source: "agent", sharedRoom, groupDm,
    ...(sharedRoom && { privateChatUrl: await privateChatUrl(organizationId, auth.current?.authenticator) }) };
}
