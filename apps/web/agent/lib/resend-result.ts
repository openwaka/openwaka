import { canResendTo, db, effectiveContextMode, readParts, refusedResultOf, resolveScheduledTarget, scheduledTriggerOf, tables, transaction, WHATSAPP_AWAITING_REPLY } from "@waka/db";
import { lockedRunTask } from "@waka/db/reminder-management";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SlackEventContext } from "eve/channels/slack";
import type { TelegramChannelContext } from "eve/channels/telegram";

import { captureProductEvent } from "../../lib/analytics/product-server";
import type { OrgActor } from "../../lib/api/org-context";
import { chatAudience, requireScheduledSlackAudience, teamAudience } from "./chat-audience";
import { scheduledAuth } from "./scheduled-run";
import { finishScheduledRun, markDeliveryUnknown, unfinishedRunLine } from "./scheduled-result";
import { requireSlackDeliveryTarget, slackThreadTarget } from "./slack-auth";
import { ATTACHMENTS_LOST, reviewSlackPost } from "./slack-external-review";
import { slackWebhookContext } from "./slack-webhook";
import { teamsHandle } from "./teams-directory";
import { deliverTeamsRun, teamsReplyWay, teamsRun } from "./teams-scheduled";

const unavailable = { ok: false, error: "result_unavailable" } as const;

/** Claim only the failed assistant segment. No new occurrence, session or tool calls. */
async function claim(actor: OrgActor, reminderId: string, runId: string, reviewedChat?: string | null) {
  return transaction(async tx => {
    const checked = await lockedRunTask(tx, actor, reminderId);
    if (!checked.ok) return checked;
    const task = checked.current;
    if (task.status === "cancelled" || (reviewedChat !== undefined && task.chatId !== reviewedChat)) return unavailable;
    const run = await tx.query.reminderOccurrence.findFirst({
      where: { id: runId, reminderId, status: "executed" },
      columns: { messageId: true }, with: { message: { columns: { createdByUserId: true, parts: true } } },
    });
    if (!run?.messageId || run.message?.createdByUserId !== task.createdByUserId) return unavailable;
    const trigger = readParts(run.message.parts);
    if (!canResendTo(task.visibility, trigger)) return unavailable;
    const m = tables.message;
    // The task lock above keeps competing requests from reading the same failure.
    const segment = await tx.query.message.findFirst({
      where: { organizationId: actor.organizationId, turnId: run.messageId, role: "assistant", status: "failed",
        RAW: message => sql`${message.parts} @> '[{"type":"data-refused-result"}]'::jsonb` },
      columns: { id: true, parts: true, error: true, finishedAt: true },
    });
    const text = refusedResultOf(segment?.parts);
    if (!segment || !text) return unavailable;
    await tx.update(m).set({ status: "unknown", error: null, finishedAt: null }).where(eq(m.id, segment.id));
    return { ok: true as const, task, audience: scheduledTriggerOf(trigger)?.audience, turnId: run.messageId, segmentId: segment.id, text, runId,
      failure: { error: segment.error, finishedAt: segment.finishedAt } };
  });
}

type Claim = Extract<Awaited<ReturnType<typeof claim>>, { ok: true }>;

/** Use the installed Eve adapter without starting a turn or writing an assistant message into model history. */
function channelContext<T>(channel: object, state: object) {
  const adapter = Reflect.get(channel, "adapter") as { state: object; createAdapterContext(input: { state: object }): T };
  return adapter.createAdapterContext({ state: { ...structuredClone(adapter.state), ...state } });
}

async function prepare({ task, audience, segmentId, turnId, text, runId, failure }: Claim) {
  const resolved = await resolveScheduledTarget(task);
  if (!resolved.ok) return;
  const { target } = resolved;
  const visibility = task.visibility === "org" ? "org" : "personal";
  const auth = await scheduledAuth(target, visibility, {
    ...(target.memberId && { scheduledRecipientMemberId: target.memberId }),
    scheduledReminderId: task.id, scheduledOccurrenceId: runId, scheduledTurnId: turnId, scheduledSegmentId: segmentId,
    threadId: target.threadId, scheduledChatId: target.chatRowId, scheduledPlatform: target.platform,
    scheduledVisibility: visibility, scheduledContextMode: effectiveContextMode(task),
  });
  const key = crypto.randomUUID();
  switch (target.platform) {
    case "slack": {
      const { default: slack, postScheduledSlackResult } = await import("../channels/slack");
      const { connection, teamId, channelId, threadTs } = await requireSlackDeliveryTarget(
        target.organizationId, auth.attributes, slackThreadTarget(target.threadId));
      const channel = channelContext<SlackEventContext>(slack, { teamId, installationTeamId: teamId, channelId, threadTs: threadTs ?? "" });
      const session = { auth: { current: auth } };
      const room = await chatAudience(session.auth);
      const recipient = await requireScheduledSlackAudience(session.auth, room);
      if (recipient) return async () => {
        // The creator reviews the saved text like the draft that did not arrive.
        const attachmentsLost = !!failure.error?.endsWith(ATTACHMENTS_LOST);
        const draft = await reviewSlackPost({ ...recipient, orgId: target.organizationId, connectionId: connection.id, teamId, channelId,
          post: false, attachmentsLost }, connection.botToken, text, threadTs).catch(() => undefined);
        if (!draft) return void await finishScheduledRun(segmentId, "slack_preview_failed" + (attachmentsLost ? ATTACHMENTS_LOST : ""));
        await db.update(tables.message).set({ status: "done", parts: [] }).where(and(eq(tables.message.id, segmentId), eq(tables.message.status, "unknown")));
        return "awaiting_approval" as const;
      };
      // External auto-posts require the same recorded audience. Never publish internal work to a newly shared room.
      const internal = teamAudience(room.audience);
      if (!internal && (audience?.audience !== "external" || audience.chatId !== target.chatRowId)) return;
      return () => slackWebhookContext.run({ connection }, () => postScheduledSlackResult({ channel, session }, segmentId, text, internal, key));
    }
    case "teams": {
      const { default: teams } = await import("../channels/teams");
      const { replyParts } = await import("./teams-messaging");
      const checked = await teamsRun(auth);
      if (!checked) return;
      const { scope, serviceUrl, conversationId, tenant, botId, replyToActivityId } = checked;
      const handle = teamsHandle(teams, { bot: { id: botId }, conversationType: scope, serviceUrl, tenantId: tenant, conversationId, replyToActivityId });
      return async () => {
        const { line, stopped } = await unfinishedRunLine(segmentId, true, teamsReplyWay(handle));
        await deliverTeamsRun(auth, handle, replyParts(text + line), text, stopped);
      };
    }
    case "telegram": {
      const { default: telegram, deliverScheduledTelegram } = await import("../channels/telegram");
      const chatId = target.telegramUserId;
      const channel = channelContext<TelegramChannelContext>(telegram, { chatId, chatType: "private" });
      return () => deliverScheduledTelegram(auth, segmentId, text, key, chatId, value => channel.telegram.post(value));
    }
    case "imessage": {
      const { deliverScheduledImessage } = await import("../channels/imessage");
      return () => deliverScheduledImessage(auth, segmentId, text, key, target.threadId);
    }
    case "whatsapp": {
      const { configuredWhatsapp, deliverScheduledWhatsapp } = await import("../channels/whatsapp");
      const bridge = await configuredWhatsapp();
      if (bridge) return () => deliverScheduledWhatsapp(auth, target.threadId, text, key, bridge.scheduledDelivery);
      return;
    }
    case "web": {
      const { appendReply } = await import("../channels/web");
      const { settleWebScheduledRun } = await import("./web-scheduled");
      return () => settleWebScheduledRun(auth, null, text, ({ id, threadId, heading, text, link }) =>
        appendReply(threadId, id, text, { heading, link }));
    }
  }
}

export async function resendResult(actor: OrgActor, reminderId: string, runId: string, reviewedChat?: string | null) {
  const result = await claim(actor, reminderId, runId, reviewedChat);
  if (!result.ok) return result;
  const { task, segmentId, text } = result;
  const channel = task.chat?.platform ?? "whatsapp";
  const send = await prepare(result).catch((error: unknown) => {
    console.warn("Could not prepare a saved result", { segmentId, reason: error instanceof Error ? error.message : "unknown" });
    return undefined;
  });
  const m = tables.message;
  if (!send || !await db.query.reminder.findFirst({
    where: { id: task.id, chatId: task.chatId ?? { isNull: true }, visibility: task.visibility,
      createdByUserId: task.createdByUserId ?? { isNull: true }, status: { ne: "cancelled" } }, columns: { id: true },
  })) {
    // No post was attempted. Keep the result available until the destination is repaired.
    await db.update(m).set({ status: "failed", ...result.failure })
      .where(and(eq(m.id, segmentId), eq(m.status, "unknown")));
    return { ok: false as const, error: "channel_not_connected" };
  }
  let sent: unknown;
  try {
    sent = await send();
  } catch {
    await markDeliveryUnknown(segmentId, channel);
  }
  const row = await db.query.message.findFirst({ where: { id: segmentId }, columns: { status: true, error: true, parts: true } });
  // Nothing arrived, for example outside the WhatsApp window without a usable template. Keep the result for another attempt.
  const lost = row?.status === "failed" && row.error !== WHATSAPP_AWAITING_REPLY && !refusedResultOf(row.parts);
  // Sending it later does not make the run longer.
  await db.update(m).set({ finishedAt: result.failure.finishedAt, ...(lost && { parts: [{ type: "data-refused-result", data: { text } }] }) })
    .where(and(eq(m.id, segmentId), inArray(m.status, ["done", "failed"])));
  const status = row?.status === "done" ? sent === "awaiting_approval" ? sent : "delivered" : row?.error === WHATSAPP_AWAITING_REPLY ? "awaiting_reply"
    : row?.status === "failed" ? "failed" : "unknown";
  captureProductEvent("waka_scheduled_result_resent", {
    orgId: actor.organizationId, userId: actor.userId, source: actor.source ?? "web", key: crypto.randomUUID(),
  }, { channel, outcome: status });
  return { ok: true as const, status };
}
