import { db, effectiveContextMode, refusedResultOf, type MessagePart } from "@waka/db";
import { type TeamsHandle } from "eve/channels/teams";
import { z } from "zod";

import { logEvent } from "../../lib/event-log";
import { updateStopNotice } from "../../lib/stopped-runs";
import { teamsEnabled } from "../../lib/teams-config";
import { patientTeamsCheck } from "./teams-channel-members";
import { noteTeamsReply } from "./teams-follow";
import { teamsRetryCheck, teamsSessionAddress, verifiedTeamsConversation } from "./teams-directory";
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

type Principal = MemberAuth["current"];

const run = route.extend({
  orgId: id, threadId: id, scheduledChatId: id, scheduledPlatform: z.literal("teams"),
  scheduledTurnId: id, scheduledOccurrenceId: id, scheduledSegmentId: id, scheduledReminderId: id, scheduledRecipientMemberId: id,
  scheduledVisibility: z.enum(["org", "personal"]), scheduledContextMode: z.enum(["task", "conversation"]),
});

/** Reconstruct a claimed delivery from its segment, task and live membership. Never trust a caller-supplied destination. */
async function claimedRun(auth: Principal) {
  if (auth?.authenticator !== "waka-teams" || auth.attributes.teamsExternalFingerprint !== undefined) return;
  const attrs = run.safeParse(auth.attributes).data;
  if (!attrs || auth.issuer !== "scheduled:" + attrs.scheduledOccurrenceId) return;
  const destination = teamsDestination(attrs);
  if (!destination || destination.channelId !== attrs.threadId) return;
  const { orgId, scheduledRecipientMemberId: memberId, scheduledChatId: chatId } = attrs;
  const [segment, occurrence] = await Promise.all([
    db.query.message.findFirst({
      where: { id: attrs.scheduledSegmentId, organizationId: orgId, role: "assistant", status: "unknown" },
      columns: { turnId: true, error: true, chatId: true, parts: true }, with: {
        turn: { columns: { createdByUserId: true } },
      },
    }),
    db.query.reminderOccurrence.findFirst({
      where: { id: attrs.scheduledOccurrenceId, reminderId: attrs.scheduledReminderId, status: "executed" },
      columns: { messageId: true }, with: { reminder: { columns: { organizationId: true, createdByUserId: true,
        visibility: true, contextMode: true, executionMode: true, chatId: true },
        with: { chat: { columns: { organizationId: true, channelId: true, chatType: true, platform: true, threadRootId: true } } } } },
    }),
  ]);
  const task = occurrence?.reminder;
  const chat = task?.chat;
  const userId = segment?.turn.createdByUserId;
  if (!userId || !task || !segment || !chat || segment.turnId !== occurrence.messageId || segment.turnId !== attrs.scheduledTurnId ||
      (segment.chatId !== chatId && !refusedResultOf(segment.parts)) || segment.error === "teams_delivery_unknown" ||
      task.createdByUserId !== userId || task.organizationId !== orgId || task.chatId !== chatId ||
      task.visibility !== attrs.scheduledVisibility || task.executionMode !== "turn" ||
      effectiveContextMode(task) !== attrs.scheduledContextMode || chat.organizationId !== orgId ||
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
