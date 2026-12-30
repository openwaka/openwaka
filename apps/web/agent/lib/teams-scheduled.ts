import { db, runningEventHandler, effectiveContextMode, refusedResultOf, type MessagePart } from "@waka/db";
import { type TeamsHandle } from "eve/channels/teams";
import { z } from "zod";

import { logEvent } from "../../lib/event-log";
import { updateStopNotice } from "../../lib/stopped-runs";
import { teamsEnabled } from "../../lib/teams-config";
import { patientTeamsCheck } from "./teams-channel-members";
import { noteTeamsReply } from "./teams-follow";
import { teamsHandle, teamsRetryCheck, teamsSessionAddress, verifiedTeamsConversation } from "./teams-directory";
import { failScheduledRun, finishScheduledRun, markDeliveryUnknown, recordScheduledOutcome, withholdScheduledRun } from "./scheduled-result";
import type { MemberAuth } from "./tool-support";

const id = z.string().trim().min(1);
const route = z.object({
  teamsConnectionId: id, teamsTenantId: id, teamsUserId: id, teamsAadObjectId: id,
  teamsConversationType: z.enum(["personal", "groupChat", "channel"]),
  teamsConversationId: id, teamsReplyToId: z.string(),
});

// Never store service URLs or credentials on a task. A room-memory index is
// an unrelated two-element array and cannot be used as a delivery address.
// A scheduled run may start a new post in a channel or group chat. It then has no activity to reply to.
export function teamsDestination(attrs: Record<string, unknown>, newPost = attrs.scheduledSegmentId !== undefined) {
  const parsed = route.safeParse(attrs).data;
  if (!parsed) return null;
  const [room, anchor, extra] = parsed.teamsConversationId.split(";messageid=");
  const personal = parsed.teamsConversationType === "personal";
  if (!room || extra !== undefined || (anchor !== undefined &&
      (parsed.teamsConversationType !== "channel" || anchor !== parsed.teamsReplyToId))) return null;
  if (personal ? !!parsed.teamsReplyToId : parsed.teamsReplyToId !== parsed.teamsReplyToId.trim() || (!parsed.teamsReplyToId && !newPost)) return null;
  // Directory checks use the room. Connector sends must retain the original conversation ID.
  return { room, fields: parsed, channelId: JSON.stringify(parsed), chatType: personal ? "p2p" as const : "group" as const };
}

export function readTeamsDestination(value: string) {
  try {
    const parsed = teamsDestination(JSON.parse(value), true);
    return parsed?.channelId === value ? parsed : null;
  } catch { return null; }
}

/** Whether two addresses are one private chat, group chat or channel thread. In a group chat each message has its own reply anchor. */
export function sameTeamsConversation(first: string, second: string) {
  const place = (value: string) => {
    const target = readTeamsDestination(value);
    if (!target) return;
    const { teamsConversationType, teamsReplyToId } = target.fields;
    return JSON.stringify({ ...target.fields, teamsConversationId: target.room, teamsReplyToId: teamsConversationType === "channel" && teamsReplyToId });
  };
  const expected = place(first);
  return expected !== undefined && expected === place(second);
}

type Principal = MemberAuth["current"];

const run = route.extend({
  orgId: id, threadId: id, scheduledChatId: id, scheduledPlatform: z.literal("teams"),
  scheduledTurnId: id, scheduledOccurrenceId: id, scheduledSegmentId: id, scheduledRecipientMemberId: id,
  /** Exactly one: the scheduled task, or the run of an event automation. */
  scheduledReminderId: id.optional(), eventRunId: id.optional(),
  scheduledVisibility: z.enum(["org", "personal"]), scheduledContextMode: z.enum(["task", "conversation"]),
});

/** What started this run, as it is saved now: a scheduled task, or an event handler still pointing at this destination. */
async function claimedTask({ orgId, scheduledOccurrenceId, scheduledReminderId, eventRunId }: z.infer<typeof run>) {
  const chat = { columns: { organizationId: true, channelId: true, chatType: true, platform: true, threadRootId: true } } as const;
  if (scheduledReminderId && !eventRunId) {
    const occurrence = await db.query.reminderOccurrence.findFirst({
      where: { id: scheduledOccurrenceId, reminderId: scheduledReminderId, status: "executed" },
      columns: { messageId: true }, with: { reminder: { columns: { organizationId: true, createdByUserId: true,
        visibility: true, contextMode: true, executionMode: true, chatId: true }, with: { chat } } },
    });
    if (occurrence?.reminder?.executionMode !== "turn") return;
    return { ...occurrence.reminder, contextMode: effectiveContextMode(occurrence.reminder), turnId: occurrence.messageId };
  } else if (eventRunId && !scheduledReminderId && eventRunId === scheduledOccurrenceId) {
    const started = await db.query.eventHandlerRun.findFirst({
      where: { id: eventRunId, organizationId: orgId, status: "running" }, columns: { handlerId: true, turnMessageId: true },
    });
    if (!started) return;
    const handler = await db.query.eventHandler.findFirst({
      where: { id: started.handlerId, organizationId: orgId, deliveryChannel: "chat", ...runningEventHandler },
      columns: { organizationId: true, createdByUserId: true, visibility: true, targetChatId: true },
    });
    const target = handler?.targetChatId && await db.query.chat.findFirst({ where: { id: handler.targetChatId }, ...chat });
    if (target) return { ...handler, contextMode: "task", chatId: handler.targetChatId, chat: target, turnId: started.turnMessageId };
  }
}

/** Reconstruct a claimed delivery from its segment, task and live membership. Never trust a caller-supplied destination. */
async function claimedRun(auth: Principal) {
  if (auth?.authenticator !== "waka-teams" || auth.attributes.teamsExternalFingerprint !== undefined) return;
  const attrs = run.safeParse(auth.attributes).data;
  if (!attrs || auth.issuer !== "scheduled:" + attrs.scheduledOccurrenceId) return;
  const destination = teamsDestination(attrs);
  if (!destination || destination.channelId !== attrs.threadId) return;
  const { orgId, scheduledRecipientMemberId: memberId, scheduledChatId: chatId } = attrs;
  const [segment, task] = await Promise.all([
    db.query.message.findFirst({
      where: { id: attrs.scheduledSegmentId, organizationId: orgId, role: "assistant", status: "unknown" },
      columns: { turnId: true, error: true, chatId: true, parts: true }, with: {
        turn: { columns: { createdByUserId: true } },
      },
    }),
    claimedTask(attrs),
  ]);
  const chat = task?.chat;
  const userId = segment?.turn.createdByUserId;
  if (!userId || !task || !segment || !chat || segment.turnId !== task.turnId || segment.turnId !== attrs.scheduledTurnId ||
      (segment.chatId !== chatId && !refusedResultOf(segment.parts)) || segment.error === "teams_delivery_unknown" ||
      task.createdByUserId !== userId || task.organizationId !== orgId || task.chatId !== chatId ||
      task.visibility !== attrs.scheduledVisibility || task.contextMode !== attrs.scheduledContextMode || chat.organizationId !== orgId ||
      chat.platform !== "teams" || chat.channelId !== attrs.threadId || chat.threadRootId !== memberId ||
      chat.chatType !== destination.chatType) return;
  if (task.visibility === "personal") {
    if (destination.chatType !== "p2p" || auth.principalType !== "user" || auth.principalId !== userId ||
        auth.attributes.memberId !== memberId || auth.attributes.userId !== userId) return;
  } else if (auth.principalType !== "service" || auth.principalId !== orgId ||
      auth.attributes.userId || auth.attributes.memberId || attrs.scheduledContextMode !== "task") return;
  return { attrs, userId, error: segment.error };
}

type Claim = NonNullable<Awaited<ReturnType<typeof claimedRun>>>;

async function verifyRecipient({ attrs, userId }: Claim, signal = new AbortController().signal) {
  const { orgId, scheduledRecipientMemberId: memberId } = attrs;
  if (!await teamsEnabled(orgId) || !await db.query.member.findFirst({
    where: { id: memberId, organizationId: orgId, userId }, columns: { id: true },
  })) return;
  const verified = await verifiedTeamsConversation(orgId, userId, attrs, signal);
  if (!verified) return;
  const { room, scope, tenant, installation } = verified;
  const replyToActivityId = attrs.teamsReplyToId || null;
  const address = teamsSessionAddress({
    tenantId: tenant, conversationId: room, replyToActivityId: scope === "channel" ? replyToActivityId : null,
    connectionId: installation, memberId, senderId: attrs.teamsUserId,
  });
  return { userId, memberId, ...verified, address, conversationId: attrs.teamsConversationId, replyToActivityId, threadId: attrs.threadId };
}

export function scheduledTeamsPrincipal(auth: Principal) {
  return auth?.authenticator === "waka-teams" && (auth.issuer?.startsWith("scheduled:") ||
    auth.attributes.scheduledOccurrenceId !== undefined || auth.attributes.scheduledSegmentId !== undefined ||
    auth.attributes.scheduledPlatform !== undefined);
}

export async function teamsRun(auth: Principal, signal?: AbortSignal) {
  const claim = await claimedRun(auth);
  if (claim && !claim.error) return verifyRecipient(claim, signal);
}

/** Posts to the verified destination of a run without a Teams session. */
export async function teamsRunHandle(auth: Principal) {
  const checked = await teamsRun(auth);
  if (!checked) return;
  const { default: teams } = await import("../channels/teams");
  const { scope, serviceUrl, conversationId, tenant, botId, replyToActivityId } = checked;
  return teamsHandle(teams, { bot: { id: botId }, conversationType: scope, serviceUrl, tenantId: tenant, conversationId, replyToActivityId });
}

async function authorized(claim: Claim, handle: TeamsHandle) {
  const target = await verifyRecipient(claim).catch(() => undefined);
  return !!target && target.serviceUrl === handle.serviceUrl && target.tenant === handle.tenantId &&
    target.scope === handle.conversationType && target.conversationId === handle.conversationId &&
    target.replyToActivityId === (handle.replyToActivityId ?? null);
}

function withheld(unanswered: boolean) {
  logEvent("channel.send_failed", { platform: "teams", reason: unanswered ? "verification_unavailable" : "destination_unverified" }, "WARN");
}

export async function markTeamsDeliveryUnknown(segmentId: string, sent?: MessagePart[]) {
  await markDeliveryUnknown(segmentId, "teams", sent);
}

/** Where a notice can be answered: a channel thread, or the whole group or private chat. `newRoot` is a new post, which starts its own thread. */
export const teamsNoticeThread = ({ conversationId, conversationType, replyToActivityId }: TeamsHandle, newRoot?: string) =>
  "teams:" + JSON.stringify([conversationId.split(";messageid=")[0], ...(conversationType === "channel" ? [replyToActivityId ?? newRoot] : [])]);

/** In a room a message without a mention may never reach Waka. */
export const teamsReplyWay = ({ conversationType }: TeamsHandle) => conversationType === "personal" ? "chat" : "mention";

export async function deliverTeamsRun(auth: Principal, handle: TeamsHandle, parts: Iterable<string>, original?: string, stopped = false) {
  const segmentId = auth?.attributes.scheduledSegmentId;
  if (typeof segmentId !== "string") return;
  const sent: MessagePart[] = [];
  let first: string | undefined;
  for (const text of parts) {
    let live = true;
    const { value: claim, unanswered } = await patientTeamsCheck(async () => {
      // The run can end while this waits for Teams.
      const current = await claimedRun(auth);
      live = !!current && !current.error;
      return current && live && await authorized(current, handle) ? current : undefined;
    });
    if (!live) {
      if (sent.length) await markTeamsDeliveryUnknown(segmentId, sent);
      return;
    }
    if (!claim) {
      withheld(unanswered);
      if (sent.length) await markTeamsDeliveryUnknown(segmentId, sent);
      else await withholdScheduledRun(segmentId, "teams_recipient_unavailable", original ?? text);
      return;
    }
    try {
      const { id } = await teamsRetryCheck.run(async () => {
        const active = await claimedRun(auth);
        return !!active && !active.error && await authorized(active, handle);
      }, () => handle.sendActivity(text));
      if (!id) throw new Error("Missing Teams receipt");
      first ??= id;
      // A new post starts its own thread.
      if (!sent.length) await noteTeamsReply(claim.attrs, handle, { id, text }, id);
      sent.push({ type: "tool-post_message", toolCallId: id, state: "output-available", input: { text }, output: { ok: true } });
    } catch (error) {
      // Eve includes the Connector status in this error, separately from access-token failures.
      if (!sent.length && original && error instanceof Error && /^Teams (send|reply) activity failed with HTTP 4\d\d\.$/.test(error.message)) {
        return failScheduledRun(segmentId, "teams_send_failed", async (_text, { markdown }) => {
          if (await authorized(claim, handle)) await teamsRetryCheck.run(() => authorized(claim, handle), () => handle.sendActivity(markdown));
        }, original);
      }
      // The Connector may have accepted the message. Never retry an ambiguous send.
      await markTeamsDeliveryUnknown(segmentId, sent);
      return;
    }
  }
  await recordScheduledOutcome(segmentId);
  await finishScheduledRun(segmentId, null, sent);
  if (first) await updateStopNotice(auth?.attributes.scheduledOccurrenceId, teamsNoticeThread(handle, first), stopped);
}

export async function settleTeamsRun(auth: Principal, handle: TeamsHandle, error: string | null) {
  const segmentId = auth?.attributes.scheduledSegmentId;
  if (typeof segmentId !== "string") return;
  const claim = await claimedRun(auth);
  if (!claim) return;
  const reason = error ?? claim.error;
  if (!reason) {
    await recordScheduledOutcome(segmentId);
    await finishScheduledRun(segmentId, null);
    return;
  }
  await failScheduledRun(segmentId, reason, async (_text, { markdown, stopped }) => {
    const { value: allowed, unanswered } = await patientTeamsCheck(() => authorized(claim, handle));
    if (!allowed) return withheld(unanswered);
    const { id } = await teamsRetryCheck.run(() => authorized(claim, handle), () => handle.sendActivity(markdown));
    if (id) await updateStopNotice(claim.attrs.scheduledOccurrenceId, teamsNoticeThread(handle, id), stopped);
  }, undefined, teamsReplyWay(handle));
}
