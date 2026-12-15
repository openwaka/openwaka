import { db, effectiveContextMode, readS3IntegrationEnv, webThreadId, whatsappLinkedMemberOf } from "@waka/db";

import { chatAudience, teamAudience } from "./chat-audience";
import { isSlackPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { type SessionIdentity } from "./identity";
import { type SlackAudience } from "./slack-channel-meta";
import { isExternalSlackSender, memberScope, requireMember, type MemberAuth } from "./tool-support";

export type MemorySlot = "organization" | "personal" | "channel" | "task";
type Grant = { scope: string[]; writable: boolean };
type Grants = Partial<Record<MemorySlot, Grant>>;

/**
 * Conversation memory for a turn. A scheduled run reads but never writes it. A task-mode run (isolated) reads
 * organization memory and, in a 1:1 chat, the member's personal memory, but not the room's channel memory.
 */
export function memoryGrants(identity: SessionIdentity, audience: SlackAudience, scheduled: boolean, room?: [string, string], isolated = false, teamAllowed = teamAudience(audience)): Grants {
  const { orgId, memberId } = identity;
  const grants: Grants = {};
  if (teamAllowed) {
    grants.organization = { scope: [orgId], writable: !scheduled &&
      (audience === "external" || (!!memberId && (audience === "direct" || audience === "public"))) };
  }
  if (!memberId) {
    if (teamAllowed && audience === "external" && room && !isolated) {
      grants.channel = { scope: [orgId, "slack", ...room], writable: !scheduled };
    }
    return grants;
  }
  if (audience === "direct") grants.personal = { scope: [orgId, memberId], writable: !scheduled };
  else if (room && !isolated) grants.channel = { scope: [orgId, "slack", ...room], writable: !scheduled };
  return grants;
}

/**
 * Task memory for a task-mode scheduled run, partitioned by task, visibility, platform, audience type and destination
 * chat, so a new visibility or audience starts empty. The run must still be this task's claimed occurrence with the
 * same visibility, mode and destination. A cancelled task stays readable for the claimed run but rejects writes; a
 * paused one does not interrupt it.
 */
async function taskGrant(orgId: string, attrs: Record<string, unknown>, audience: SlackAudience, teamAllowed = teamAudience(audience)): Promise<Grant | undefined> {
  const { scheduledContextMode: mode, scheduledOccurrenceId: occurrenceId, scheduledReminderId: reminderId,
    scheduledVisibility: visibility, scheduledChatId: chatId, scheduledPlatform: platform, scheduledSegmentId: segmentId } = attrs;
  if (mode !== "task" || !teamAllowed || (visibility === "personal" && audience !== "direct")) return;
  if (typeof occurrenceId !== "string" || typeof reminderId !== "string" || typeof chatId !== "string" ||
      typeof platform !== "string" || typeof segmentId !== "string" || (visibility !== "personal" && visibility !== "org")) return;
  const segment = await db.query.message.findFirst({
    where: { id: segmentId, organizationId: orgId, chatId, role: "assistant" },
    columns: { turnId: true }, with: { chat: { columns: { platform: true } } },
  });
  if (!segment || segment.chat.platform !== platform) return;
  const occurrence = await db.query.reminderOccurrence.findFirst({
    where: { id: occurrenceId, reminderId, messageId: segment.turnId, status: "executed" },
    columns: {},
    with: { reminder: { columns: { organizationId: true, visibility: true, contextMode: true, chatId: true, status: true, executionMode: true } } },
  });
  const task = occurrence?.reminder;
  if (!task || task.organizationId !== orgId || task.executionMode !== "turn" || task.visibility !== visibility ||
      effectiveContextMode(task) !== "task" || (task.chatId !== null && task.chatId !== chatId) ||
      (task.chatId === null && platform !== "whatsapp")) return;
  return { scope: [orgId, reminderId, visibility, platform, audience, chatId], writable: task.status !== "cancelled" };
}

export function hasMemoryStorage() {
  return !!(readS3IntegrationEnv(process.env).WAKA_S3_BUCKET_NAME || (!process.env.VERCEL && process.env.WAKA_LOCAL_BLOB_DIR?.trim()));
}

async function authorizedGrants(auth: MemberAuth, signal: AbortSignal, fresh = false): Promise<Grants> {
  const principal = auth.current;
  const identity = memberScope(auth);
  if (!principal || !identity || !hasMemoryStorage()) return {};
  const { orgId, memberId, userId } = identity;
  const attrs = principal.attributes;
  const scheduled = !!attrs.scheduledOccurrenceId;
  const isolated = scheduled && attrs.scheduledContextMode === "task";
  if (isExternalSlackSender(auth)) {
    const { audience, room, teamAllowed } = await chatAudience(auth, fresh ? undefined : signal);
    return room && audience === "external" && teamAllowed ? memoryGrants(identity, audience, false, room, false, true) : {};
  }
  if (!memberId && (!scheduled || principal.principalType !== "service" || principal.principalId !== orgId)) return {};
  // Channel events and scheduled runs may resume after a member leaves or a binding changes.
  try { await requireMember(auth); } catch { return {}; }
  const recipient = memberId ?? attrs.scheduledRecipientMemberId;
  if (principal.authenticator === "waka-slack" && scheduled && recipient === undefined) {
    const { audience, room, teamAllowed } = await chatAudience(auth, fresh ? undefined : signal);
    if (!room || audience !== "external" || !teamAllowed) return {};
    const grants = memoryGrants(identity, audience, true, room, isolated, teamAllowed);
    const task = await taskGrant(orgId, attrs, audience, teamAllowed);
    if (task) grants.task = task;
    return grants;
  }
  if (typeof recipient !== "string") return {};
  const member = await db.query.member.findFirst({
    where: { id: recipient, organizationId: orgId, ...(userId && { userId }) },
    columns: {}, with: { user: { columns: { email: true } } },
  });
  if (!member) return {};
  const slackOnly = isSlackPlaceholderEmail(member.user.email);
  if (slackOnly && (principal.authenticator !== "waka-slack" || scheduled)) return {};

  if (principal.authenticator === "waka-slack") {
    signal.throwIfAborted();
    const { audience, room, teamAllowed } = await chatAudience(auth, fresh ? undefined : signal);
    if (!room) return {};
    const grants = memoryGrants(identity, audience, scheduled, room, isolated, teamAllowed);
    if (slackOnly) delete grants.personal;
    const task = scheduled ? await taskGrant(orgId, attrs, audience, teamAllowed) : undefined;
    if (task) grants.task = task;
    return grants;
  }
  if (principal.authenticator === "waka-web" && memberId && attrs.webThreadId !== webThreadId(memberId)) return {};
  if (principal.authenticator === "waka-whatsapp" && memberId) {
    const linked = typeof attrs.waUserId === "string" && await whatsappLinkedMemberOf(attrs.waUserId);
    if (!linked || linked.organizationId !== orgId || linked.memberId !== memberId || linked.userId !== userId) return {};
  }
  const grants = memoryGrants(identity, "direct", scheduled, undefined, isolated);
  const task = scheduled ? await taskGrant(orgId, attrs, "direct") : undefined;
  if (task) grants.task = task;
  return grants;
}

// Share checks among slots of one turn. Writes always revalidate, including each conditional-write retry.
const reads = new WeakMap<AbortSignal, WeakMap<object, Promise<Grants>>>();
export async function memoryGrant(slot: MemorySlot, auth: MemberAuth, signal: AbortSignal, fresh = false) {
  const principal = auth.current;
  if (!principal) return;
  if (fresh) return (await authorizedGrants(auth, signal, true))[slot];
  let byPrincipal = reads.get(signal);
  if (!byPrincipal) reads.set(signal, byPrincipal = new WeakMap());
  let grants = byPrincipal.get(principal);
  if (!grants) byPrincipal.set(principal, grants = authorizedGrants(auth, signal));
  return (await grants)[slot];
}
