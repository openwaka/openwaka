import { isUnifiedGoalsEnabled } from "../../lib/feature-flags";
import { hasMemoryStorage } from "../../lib/api/blob-runtime";
import { createHash } from "node:crypto";
import { db, tables, effectiveContextMode, ensureChat, parseWebThreadId, whatsappLinkedMemberOf } from "@waka/db";
import { and, eq, isNull, sql } from "drizzle-orm";

import { chatAudience, principalCacheKey, teamAudience } from "./chat-audience";
import { isSlackPlaceholderEmail, isTeamsPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { type SessionIdentity } from "./identity";
import { currentEmailLink } from "./email-auth";
import { currentImessageLink } from "./imessage-auth";
import { slackThreadTarget } from "./slack-auth";
import { recentTeamsRoom, verifyRoom } from "./teams-directory";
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
  if (teamAllowed && (audience !== "external" || memberId)) {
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
  if (typeof occurrenceId !== "string" || typeof chatId !== "string" ||
      typeof platform !== "string" || typeof segmentId !== "string" || (visibility !== "personal" && visibility !== "org")) return;
  const segment = await db.query.message.findFirst({
    where: { id: segmentId, organizationId: orgId, chatId, role: "assistant" },
    columns: { turnId: true }, with: { chat: { columns: { platform: true } } },
  });
  if (!segment || segment.chat.platform !== platform) return;
  if (attrs.eventRunId !== undefined) {
    if (attrs.eventRunId !== occurrenceId || reminderId !== undefined || visibility !== "org" ||
        attrs.scheduledTurnId !== segment.turnId || typeof attrs.scheduledRecipientMemberId !== "string") return;
    const { eventHandlerRun: run, eventHandler: handler, eventSource: source, member, chat } = tables;
    // The signed run and its receipt must still point at this creator and destination.
    // Never treat an event ID as a reminder or share a source's memory across handlers.
    const [task] = await db.select({ id: handler.id, target: handler.targetChatId, delivery: handler.deliveryChannel,
      owner: chat.threadRootId, type: chat.chatType }).from(run)
      .innerJoin(handler, eq(handler.id, run.handlerId))
      .innerJoin(source, eq(source.id, run.sourceId))
      .innerJoin(member, and(eq(member.organizationId, orgId), eq(member.userId, handler.createdByUserId)))
      .innerJoin(chat, and(eq(chat.organizationId, orgId), eq(chat.id, chatId)))
      .where(and(eq(run.id, occurrenceId), eq(run.organizationId, orgId), eq(run.status, "running"),
        eq(run.isDryRun, false), eq(run.turnMessageId, segment.turnId), eq(member.id, attrs.scheduledRecipientMemberId),
        eq(source.kind, "webhook"), isNull(source.ownerMemberId), eq(handler.handlerType, "agent"),
        isNull(handler.reminderId), eq(handler.visibility, "org"), eq(handler.status, "active")));
    if (!task || (task.target && task.target !== chatId)) return;
    if (task.delivery === "chat" ? !task.target : task.type !== "p2p" || task.owner !== attrs.scheduledRecipientMemberId ||
        platform !== (task.delivery === "web" ? "web" : "slack")) return;
    return { scope: [orgId, task.id, visibility, platform, audience, chatId], writable: true };
  }
  if (typeof reminderId !== "string") return;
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
  const teamsOnly = isTeamsPlaceholderEmail(member.user.email);
  if (principal.authenticator === "waka-teams") {
    if (isSlackPlaceholderEmail(member.user.email)) return {};
    if (scheduled) {
      // requireMember already checked the claimed segment, destination and current audience.
      const audience = attrs.teamsConversationType === "personal" ? "direct" : "group";
      const grants = memoryGrants(identity, audience, true);
      if (teamsOnly) delete grants.personal;
      const task = await taskGrant(orgId, attrs, audience);
      if (task) grants.task = task;
      return grants;
    }
    if (!userId || attrs.scheduledSegmentId !== undefined) return {};
    signal.throwIfAborted();
    const verified = (await (fresh ? verifyRoom(orgId, userId, attrs, signal) : recentTeamsRoom(orgId, userId, attrs)).catch(() => undefined))?.destination;
    signal.throwIfAborted();
    if (!verified) return {};
    if (verified.scope === "personal") {
      const grants = memoryGrants(identity, "direct", false);
      if (teamsOnly) delete grants.personal;
      return grants;
    }
    // Keep the room discoverable for memory deletion even after disconnect.
    const { tenant, room, installation } = verified;
    await ensureChat({ organizationId: orgId, platform: "teams", chatType: "group",
      channelId: JSON.stringify([tenant, room]), threadRootId: installation });
    return {
      organization: { scope: [orgId], writable: false },
      channel: { scope: [orgId, "teams", tenant, room], writable: true },
    };
  }
  if (teamsOnly) return {};
  const slackOnly = isSlackPlaceholderEmail(member.user.email);
  if (slackOnly && (principal.authenticator !== "waka-slack" || scheduled)) return {};

  if (principal.authenticator === "waka-slack") {
    signal.throwIfAborted();
    const { audience, room, teamAllowed } = await chatAudience(auth, fresh ? undefined : signal);
    if (!room) return {};
    // A team schedule may carry the verified member in the recipient claim instead of the service identity.
    const speaker = audience === "external" ? { ...identity, memberId: recipient } : identity;
    const grants = memoryGrants(speaker, audience, scheduled, room, isolated, teamAllowed);
    if (slackOnly) delete grants.personal;
    const task = scheduled ? await taskGrant(orgId, attrs, audience, teamAllowed) : undefined;
    if (task) grants.task = task;
    return grants;
  }
  if (principal.authenticator === "waka-web" && attrs.webAudience) return memoryGrants(identity, "private", scheduled);
  if (principal.authenticator === "waka-web" && memberId && parseWebThreadId(attrs.webThreadId)?.memberId !== memberId) return {};
  if (principal.authenticator === "waka-whatsapp" && memberId) {
    const linked = typeof attrs.waUserId === "string" && await whatsappLinkedMemberOf(attrs.waUserId);
    if (!linked || linked.organizationId !== orgId || linked.memberId !== memberId || linked.userId !== userId) return {};
  }
  if (principal.authenticator === "waka-email" && !await currentEmailLink(principal)) return {};
  if (principal.authenticator === "waka-imessage" && !await currentImessageLink(principal)) return {};
  const grants = memoryGrants(identity, "direct", scheduled, undefined, isolated);
  const task = scheduled ? await taskGrant(orgId, attrs, "direct") : undefined;
  if (task) grants.task = task;
  return grants;
}

// Share checks among slots of one turn. Writes always revalidate, including each conditional-write retry.
const reads = new WeakMap<AbortSignal, Map<string, Promise<Grants>>>();
export async function memoryGrant(slot: MemorySlot, auth: MemberAuth, signal: AbortSignal, fresh = false) {
  const principal = auth.current;
  if (!principal) return;
  if (fresh) return (await authorizedGrants(auth, signal, true))[slot];
  const key = principalCacheKey(principal);
  let byPrincipal = reads.get(signal);
  if (!byPrincipal) reads.set(signal, byPrincipal = new Map());
  let grants = byPrincipal.get(key);
  if (!grants) byPrincipal.set(key, grants = authorizedGrants(auth, signal));
  return (await grants)[slot];
}

const ORG_WRITABLE_PREFIX = "memory-org-writable";
const ORG_WRITABLE_TTL_MS = 60 * 60_000;
const MAX_ORG_WRITABLE_ENTRIES = 512;
const orgWritableMemory = new Map<string, { writable: boolean; expiresAt: number }>();

function orgWritableKey(sessionId: string, principal: NonNullable<MemberAuth["current"]>): string {
  return createHash("sha256").update(JSON.stringify([sessionId, principalCacheKey(principal)])).digest("hex");
}

function writeLocalOrgWritable(key: string, writable: boolean, expiresAt: number): void {
  orgWritableMemory.delete(key);
  if (orgWritableMemory.size >= MAX_ORG_WRITABLE_ENTRIES) {
    const oldest = orgWritableMemory.keys().next().value;
    if (oldest !== undefined) orgWritableMemory.delete(oldest);
  }
  orgWritableMemory.set(key, { writable, expiresAt });
}

/**
 * Persist the turn-level `organization` memory writability resolved during Eve's memoized `scope()`
 * so subsequent steps' `provider.tools()` checks do not re-hit Slack `users.list` on every model step.
 * Actual writes still call `memoryGrant(..., fresh = true)` fail-closed before mutating storage.
 */
export async function recordOrgMemoryWritable(sessionId: string, auth: MemberAuth, writable: boolean): Promise<void> {
  const principal = auth.current;
  if (!sessionId || !principal || principal.authenticator !== "waka-slack") return;
  const key = orgWritableKey(sessionId, principal);
  const expiresAtMs = Date.now() + ORG_WRITABLE_TTL_MS;
  writeLocalOrgWritable(key, writable, expiresAtMs);
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${ORG_WRITABLE_PREFIX}, ${key}, ${writable ? "1" : "0"}, ${new Date(expiresAtMs)})
    ON CONFLICT (key_prefix, cache_key)
    DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, updated_at = now()
  `).catch(() => undefined);
}

async function readOrgMemoryWritable(sessionId: string, principal: NonNullable<MemberAuth["current"]>): Promise<boolean | undefined> {
  if (!sessionId) return undefined;
  const key = orgWritableKey(sessionId, principal);
  const local = orgWritableMemory.get(key);
  if (local) {
    if (local.expiresAt > Date.now()) {
      orgWritableMemory.delete(key);
      orgWritableMemory.set(key, local);
      return local.writable;
    }
    orgWritableMemory.delete(key);
  }
  const rows = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = ${ORG_WRITABLE_PREFIX}
      AND cache_key = ${key}
      AND (expires_at IS NULL OR expires_at > now())
    LIMIT 1
  `, "objects").catch(() => []);
  const raw = rows[0]?.value;
  if (raw !== "1" && raw !== "0") return undefined;
  const writable = raw === "1";
  writeLocalOrgWritable(key, writable, Date.now() + ORG_WRITABLE_TTL_MS);
  return writable;
}

/**
 * Determine whether to expose `save_memory` / `remove_memory` tools for a slot whose `scope()`
 * has already been authorized and turn-memoized by Eve. Avoids calling Slack `users.list` on
 * every model step (which otherwise breaks prompt caching on Slack 429s); actual tool executions
 * still perform a live fail-closed `memoryGrant(..., fresh = true)` check.
 */
export async function memoryToolsWritable(
  slot: MemorySlot,
  sessionId: string,
  auth: MemberAuth,
  expectedScope: unknown,
  signal: AbortSignal,
  includeReviewed = false,
): Promise<boolean | "review"> {
  const principal = auth.current;
  const identity = memberScope(auth);
  if (!principal || !identity || !hasMemoryStorage()) return false;
  const expected = JSON.stringify(expectedScope);
  const attrs = principal.attributes;
  const scheduled = !!attrs.scheduledOccurrenceId;

  if (principal.authenticator !== "waka-slack") {
    const grant = await memoryGrant(slot, auth, signal, false);
    if (!grant?.writable || JSON.stringify(grant.scope) !== expected) return false;
    // Keep the same tools for every private turn, even if this message cannot authorize a change.
    // A pending card must never fall back to a direct write if the flag is disabled.
    if (slot === "organization" && principal.authenticator === "waka-web" &&
        parseWebThreadId(attrs.webThreadId)?.conversation && !attrs.webAudience &&
        (attrs.webGoalRequest || attrs.webGoalAnswer || await isUnifiedGoalsEnabled(identity.orgId))) {
      return includeReviewed && "review";
    }
    return true;
  }

  // Slack turn: Eve already ran turn-memoized `scope()` (which verified membership & audience).
  if (slot === "personal") {
    return !scheduled && Boolean(identity.memberId) && expected === JSON.stringify([identity.orgId, identity.memberId]);
  }
  if (slot === "channel") {
    const thread = scheduled ? attrs.threadId : attrs.slackThreadId;
    if (scheduled || typeof attrs.slackTeamId !== "string" || typeof thread !== "string") return false;
    const { channelId } = slackThreadTarget(thread);
    return expected === JSON.stringify([identity.orgId, "slack", attrs.slackTeamId, channelId]);
  }
  if (slot === "task") {
    if (!Array.isArray(expectedScope) || expectedScope.length !== 6) return false;
    const audience = expectedScope[4];
    if (typeof audience !== "string") return false;
    const grant = await taskGrant(identity.orgId, attrs, audience as SlackAudience, true);
    return Boolean(grant?.writable && JSON.stringify(grant.scope) === expected);
  }
  // slot === "organization"
  if (scheduled || expected !== JSON.stringify([identity.orgId])) return false;
  if (isExternalSlackSender(auth)) return true;
  const thread = attrs.slackThreadId;
  if (typeof thread === "string") {
    const { channelId } = slackThreadTarget(thread);
    if (channelId.startsWith("D")) return Boolean(identity.memberId);
  }
  const recorded = await readOrgMemoryWritable(sessionId, principal);
  if (recorded !== undefined) return recorded;
  // Direct unit tests or uncached cold fallback: compute once via memoryGrant.
  const grant = await memoryGrant(slot, auth, signal, false);
  return Boolean(grant?.writable && JSON.stringify(grant.scope) === expected);
}
