import { db } from "@waka/db";

import type { OrgActor } from "../../lib/api/org-context";
import { chatAudience, teamAudience } from "./chat-audience";
import { memberScope, requireMember, type MemberAuth } from "./tool-support";

/** The member behind an interactive chat that only this team can read. Null in scheduled runs, external and unverified rooms. */
export async function verifiedChat(auth: MemberAuth, audience = () => chatAudience(auth)) {
  const attrs = auth.current?.attributes;
  const scope = memberScope(auth);
  if (!scope?.memberId || !scope.userId || attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId) return null;
  if (!await requireMember(auth).catch(() => null)) return null;
  const room = await audience();
  if (!room.teamAllowed || !teamAudience(room.audience)) return null;
  return { organizationId: scope.orgId, userId: scope.userId, id: scope.memberId, sharedRoom: room.audience !== "direct", groupDm: room.isGroupDm === true };
}

/** Changing settings, Docs or a task's runs from chat is not offered in Teams yet, where its approval cards are untested. */
export function settingsInChat(auth: MemberAuth) {
  return auth.current?.authenticator !== "waka-teams";
}

export async function settingsChat(auth: MemberAuth, audience = () => chatAudience(auth)) {
  return settingsInChat(auth) ? verifiedChat(auth, audience) : null;
}

/** The same member with their current role, as the page's services expect an actor. */
export async function settingsActor(auth: MemberAuth): Promise<OrgActor & { memberId: string; role: string; sharedRoom: boolean; groupDm: boolean }> {
  const chat = await settingsChat(auth);
  if (!chat) throw new Error("Settings can only be used in a verified internal chat outside Teams.");
  const { organizationId, userId, id, sharedRoom, groupDm } = chat;
  const member = await db.query.member.findFirst({ where: { id, organizationId, userId }, columns: { role: true } });
  if (!member) throw new Error("A current team member is required.");
  return { organizationId, userId, memberId: id, role: member.role, source: "agent", sharedRoom, groupDm };
}
