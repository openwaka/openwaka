import { and, eq, sql } from "drizzle-orm";
import {
  WHATSAPP_AWAITING_REPLY,
  boundRow,
  db,
  readParts,
  scheduledTriggerOf,
  tables,
  type MessagePart,
  type WhatsappMember,
  type Where,
  whereSql,
} from "@waka/db";
import type { WhatsAppTemplateMessage } from "@chat-adapter/whatsapp";

import type { StateAdapter } from "chat";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { emailLocale } from "../../lib/locale";
import { updateStopNotice, withdrawStopNotice } from "../../lib/stopped-runs";
import { RefusedDelivery } from "./final-reply";
import { sessionIdentity } from "./identity";
import { failScheduledRun, finishScheduledRun, markDeliveryUnknown, undelivered, unfinishedRunLine, withholdScheduledRun } from "./scheduled-result";
import { record } from "./tool-support";
import { checkScheduledRecipient, verifyScheduledRun } from "./whatsapp-auth";
import type { createBrazilFallback } from "./whatsapp-brazil-fallback";
import { logWhatsappFailedStatus } from "./whatsapp-delivery-diagnostics";

const WINDOW_CLOSED = "whatsapp_window_closed";
const REENGAGEMENT_CODE = 131047;
const TEMPLATE_NOT_FOUND = 132001;
const RESULT_TTL = 7 * 24 * 60 * 60 * 1_000;
/** A decided skill submission. Its WhatsApp message to the member is remembered by message ID. */
export type DecidedSkill = { organizationId: string; id: string };
const skillDecisionKey = (messageId: string) => "skill-decision:" + messageId;
const TEMPLATE_LANGUAGES = { en: "en", zh: "zh_CN", "pt-BR": "pt_BR", de: "de" } as const;

type Delivery = {
  state: Pick<StateAdapter, "get" | "set">;
  phoneNumberId: string;
  templateName?: string;
  sendTemplate: (threadId: string, template: WhatsAppTemplateMessage) => Promise<{ id: string }>;
};

// Older deployments stored only the segment ID.
type ScheduledSend = string | { id: string; waUserId: string; failure?: true } | { id: string; notice: true };
type TextReceipt = { messageId: string };
type SendText = (text: string, authorize: (waUserId: string) => Promise<void>, reply?: boolean) => Promise<TextReceipt>;

export async function recordScheduledReply(
  auth: { attributes: Record<string, unknown> },
  threadId: string,
  text: string,
  deliver: SendText,
  delivery: Delivery,
) {
  const { scheduledSegmentId, waUserId } = auth.attributes;
  if (typeof scheduledSegmentId !== "string" || typeof waUserId !== "string") return;
  const identity = sessionIdentity({ current: auth });
  const eventTitle = typeof auth.attributes.eventTitle === "string" ? auth.attributes.eventTitle : undefined;
  // A result released from the WhatsApp window hold may already include the run link.
  const { line, stopped } = await unfinishedRunLine(scheduledSegmentId, false, "chat");
  const message = text.endsWith(line) ? text : text + line;
  let sent;
  try {
    sent = await deliver(message, async (recipient) => {
      if (recipient !== waUserId) throw new Error("whatsapp_not_linked");
      await verifyScheduledRun(identity, scheduledSegmentId, waUserId, threadId);
    }, true);
  } catch (error) {
    const reason = await sendFailure(error);
    if (reason === WINDOW_CLOSED) {
      await handleClosedWindow(scheduledSegmentId, "unknown", { delivery, text: message, waUserId, eventTitle });
    } else if (reason.startsWith("whatsapp_send_failed")) {
      if (auth.attributes.eventRunId || reason.startsWith("whatsapp_send_failed http=4")) {
        await notifyWhatsappScheduledFailure(auth, threadId, reason, deliver, delivery, text);
      } else await markDeliveryUnknown(scheduledSegmentId, "whatsapp");
    } else {
      await withholdScheduledRun(scheduledSegmentId, reason, text);
    }
    return;
  }
  const { messageId } = sent;
  if (!messageId) return markDeliveryUnknown(scheduledSegmentId, "whatsapp");
  const parts = [sentPart(messageId, text)];
  if (delivery.templateName) parts.push(resultPart(message, { eventTitle }));
  await finishScheduledRun(scheduledSegmentId, null, parts);
  await updateStopNotice(auth.attributes.scheduledOccurrenceId, threadId, stopped);
  const ref = delivery.templateName ? { id: scheduledSegmentId, waUserId } : scheduledSegmentId;
  // A status webhook (window closed or Brazil retry) can arrive before Graph's successful response is recorded.
  await recordScheduledMessage(messageId, ref, delivery.state, delivery);
}

export async function notifyWhatsappScheduledFailure(
  auth: { attributes: Record<string, unknown> },
  threadId: string,
  error: string,
  deliver: SendText,
  delivery: Delivery,
  refusedText?: string,
) {
  const { scheduledSegmentId: id, waUserId } = auth.attributes;
  if (typeof id !== "string" || typeof waUserId !== "string") return;
  await failScheduledRun(id, error, async (text, { stopped }) => {
    let sent: TextReceipt;
    try {
      sent = await deliver(text, async (recipient) => {
        if (recipient !== waUserId) throw new Error("whatsapp_not_linked");
        await verifyScheduledRun(sessionIdentity({ current: auth }), id, waUserId, threadId);
      });
    } catch (error) {
      if (await sendFailure(error) !== WINDOW_CLOSED) throw error;
      if (delivery.templateName) await handleClosedWindow(id, "failed", { delivery, text, waUserId, failure: true });
      return;
    }
    await updateStopNotice(auth.attributes.scheduledOccurrenceId, threadId, stopped);
    if (delivery.templateName) await db
      .update(tables.message)
      .set({ parts: sql`${JSON.stringify(boundRow([resultPart(text, { messageId: sent.messageId })]))}::jsonb || ${tables.message.parts}` })
      .where(and(eq(tables.message.id, id), eq(tables.message.status, "failed")));
    const ref = { id, waUserId, failure: true } as const;
    await recordScheduledMessage(sent.messageId, ref, delivery.state, delivery);
  }, refusedText, "chat");
}

/** Meta accepted the message and then rejected it, so the person has not seen it. */
async function withdrawNotice(segmentId: string) {
  const run = await db.query.message.findFirst({
    where: { id: segmentId }, columns: {},
    with: { chat: { columns: { channelId: true } }, turn: { columns: {}, with: { occurrence: { columns: { id: true } } } } },
  });
  if (run?.turn.occurrence) await withdrawStopNotice(run.turn.occurrence.id, run.chat.channelId);
}

export async function recordWindowClosedStatuses(
  payload: unknown, delivery: Delivery, brazil?: ReturnType<typeof createBrazilFallback>,
) {
  const { phoneNumberId, state } = delivery;
  for (const entry of items(record(payload)?.entry)) {
    for (const change of items(record(entry)?.changes)) {
      const value = record(record(change)?.value);
      if (record(value?.metadata)?.phone_number_id !== phoneNumberId) continue;
      for (const status of items(value?.statuses)) {
        const item = record(status);
        if (item?.status === "failed") logWhatsappFailedStatus(item);
        if (typeof item?.id !== "string" || !item.id) continue;
        const retry = await brazil?.handleStatus(item.id, item);
        if (retry) {
          // A retried template notice can still reach the member. Wait for its own status.
          if (retry !== "duplicate") await trackScheduledRetry(item.id, retry.retryId, delivery);
          continue;
        }
        if (item.status !== "failed") continue;
        await loseScheduledCard(item.id, state);
        const closed = items(item.errors).some((error) => record(error)?.code === REENGAGEMENT_CODE);
        if (closed) await state.set(`scheduled-window-closed:${item.id}`, true, RESULT_TTL);
        // Any failed status for a notice means the member can no longer be expected to reply to it.
        if (!closed && delivery.templateName) await state.set(`scheduled-notice-failed:${item.id}`, true, RESULT_TTL);
        const decided = closed && await state.get<DecidedSkill>(skillDecisionKey(item.id));
        if (decided) await (await import("./skill-review")).tellSubmitter(decided, true);
        const ref = await state.get<ScheduledSend>(`scheduled-message:${item.id}`);
        if (ref && (closed || (typeof ref !== "string" && "notice" in ref))) {
          const original = await state.get<string>(`br-scheduled-original:${item.id}`);
          await rejectScheduledSend(original ?? item.id, ref, delivery);
        }
      }
    }
  }
}

type CardState = { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown, ttlMs?: number): Promise<unknown> };
const scheduledCardKey = (messageId: string) => "scheduled-card:" + messageId;
const lostCardKey = (messageId: string) => "scheduled-card-lost:" + messageId;

/** Meta can accept the card of a waiting run and refuse it in a later status. Then nobody sees it, so the run must not wait. Throws if it already did. */
export async function followScheduledCard(messageId: string, card: string, state: CardState) {
  await state.set(scheduledCardKey(messageId), card, RESULT_TTL);
  if (await state.get(lostCardKey(messageId))) throw new Error(WINDOW_CLOSED);
  // The message went out again under another ID, which can be refused as well.
  const retry = await state.get<string>(`br-scheduled-retry:${messageId}`);
  if (retry) await followScheduledCard(retry, card, state);
}

async function loseScheduledCard(messageId: string, state: CardState) {
  await state.set(lostCardKey(messageId), true, RESULT_TTL);
  const card = await state.get<string>(scheduledCardKey(messageId));
  if (card) await (await import("./scheduled-budget")).dropScheduledCard(card);
}

/** Meta can accept a message and refuse it in a later status, when the member last wrote more than 24 hours ago. Throws if it already did. */
export async function recordSkillDecision({ messageId, state }: TextReceipt & Pick<Delivery, "state">, decided: DecidedSkill) {
  await state.set(skillDecisionKey(messageId), decided, RESULT_TTL);
  if (await state.get(`scheduled-window-closed:${messageId}`)) throw new Error(WINDOW_CLOSED);
}

async function linkScheduledRetry(
  original: string,
  retry: string,
  ref: ScheduledSend,
  state: Delivery["state"],
  delivery?: Delivery,
) {
  // The run's stored parts still name the first send. Keep that ID for handleClosedWindow's SQL guard.
  await state.set(`br-scheduled-original:${retry}`, original, RESULT_TTL);
  await state.set(`scheduled-message:${retry}`, ref, RESULT_TTL);
  if (await state.get(`scheduled-window-closed:${retry}`) ||
      (typeof ref !== "string" && "notice" in ref && await state.get(`scheduled-notice-failed:${retry}`))) {
    await rejectScheduledSend(original, ref, delivery);
  }
}

async function trackScheduledRetry(original: string, retry: string, delivery: Delivery) {
  const { state } = delivery;
  // Record the retry before reading scheduled-message so a fast 131026 webhook never races the send path.
  await state.set(`br-scheduled-retry:${original}`, retry, RESULT_TTL);
  const card = await state.get<string>(scheduledCardKey(original));
  if (card) await followScheduledCard(retry, card, state).catch(() => loseScheduledCard(retry, state));
  const ref = await state.get<ScheduledSend>(`scheduled-message:${original}`);
  if (ref) await linkScheduledRetry(original, retry, ref, state, delivery);
}

async function recordScheduledMessage(
  messageId: string,
  ref: ScheduledSend,
  state: Delivery["state"],
  delivery?: Delivery,
) {
  await state.set(`scheduled-message:${messageId}`, ref, RESULT_TTL);
  if (await state.get(`scheduled-window-closed:${messageId}`) ||
      (typeof ref !== "string" && "notice" in ref && await state.get(`scheduled-notice-failed:${messageId}`))) {
    await rejectScheduledSend(messageId, ref, delivery);
  }
  const retry = await state.get<string>(`br-scheduled-retry:${messageId}`);
  if (retry) await linkScheduledRetry(messageId, retry, ref, state, delivery);
}

export function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function rejectScheduledSend(messageId: string, ref: ScheduledSend, delivery?: Delivery) {
  if (typeof ref === "string") await handleClosedWindow(ref, "done", undefined, messageId);
  else if ("notice" in ref) await failPendingResult(ref.id);
  else if (delivery) await handleClosedWindow(ref.id, ref.failure ? "failed" : "done", {
    delivery, waUserId: ref.waUserId, failure: ref.failure,
  }, messageId);
}

type DeliveryReason = "window_closed" | "notice_failed" | "expired" | "invalid_result" | "recipient_replied" | "send_failed";
const deliveryScope = { id: tables.message.id, orgId: tables.message.organizationId };
function deliveryChanged(
  scope: { id: string; orgId: string; userId?: string | null }, from: "sending" | "accepted" | "awaiting_reply",
  to: "awaiting_reply" | "failed" | "expired" | "resent" | "unknown", reason: DeliveryReason, failureNotice = false,
) {
  captureProductEvent("waka_scheduled_delivery_changed", {
    orgId: scope.orgId, userId: scope.userId, source: "agent", key: [scope.id, from, to, reason, failureNotice].join(":"),
  }, { channel: "whatsapp", from_state: from, to_state: to, reason, failure_notice: failureNotice });
}

// Event bursts share the notice sent for one of them. If it fails, that result is cleared and the next event sends a new one.
// Each scheduled task still has its own notice.
function waitingNotice(chatId: string, tx: Pick<typeof db, "query">) {
  return tx.query.message.findFirst({
    where: { ...pendingResult, chatId, createdAt: { gte: resultCutoff() },
      RAW: message => sql`${message.parts} #> '{0,data,notice}' = 'true'::jsonb` },
    columns: { id: true },
  });
}

async function handleClosedWindow(
  id: string,
  status: "unknown" | "done" | "failed",
  reply?: { delivery: Delivery; text?: string; waUserId: string; failure?: true; eventTitle?: string },
  messageId?: string,
) {
  const where: Where<"message"> = {
    id, status, role: "assistant", chat: { platform: "whatsapp" },
    ...(messageId && { RAW: (message) => reply?.failure ? sql`${message.parts} #>> '{0,data,messageId}' = ${messageId}` : sql`${message.parts} #>> '{0,toolCallId}' = ${messageId}` }),
  };
  const from = messageId ? "accepted" : "sending";
  if (!reply?.delivery.templateName) {
    if (reply?.failure) return withdrawNotice(id);
    const [changed] = await db
      .update(tables.message)
      .set({
        parts: [],
        status: "failed",
        error: WINDOW_CLOSED,
        ...(status === "unknown" && { finishedAt: new Date() }),
      })
      .where(whereSql("message", where)).returning(deliveryScope);
    if (!changed) return;
    deliveryChanged(changed, from, "failed", "window_closed");
    return withdrawNotice(id);
  }
  const { state, templateName, sendTemplate } = reply.delivery;
  const run = await db.query.message
    .findFirst({
      where,
      columns: { organizationId: true, createdAt: true, parts: true, chatId: true },
      with: {
        chat: { columns: { channelId: true, threadRootId: true } },
        turn: { columns: { parts: true }, with: { createdBy: { columns: { id: true, locale: true } } } },
      },
    })
    .then((row) => row ?? null);
  if (!run) return;
  const eventTitle = reply.eventTitle ?? resultOf(run.parts)?.eventTitle;
  const title = eventTitle ?? scheduledTriggerOf(readParts(run.turn.parts))?.title;
  const user = run.turn.createdBy;
  const text = reply.text ?? resultOf(run.parts)?.text;
  const canSendNotice = title && user && text && run.createdAt >= resultCutoff();
  // A window notice occupies the first part. Its lifetime is independent of a refused result.
  const saved = !reply.failure ? sql`'[]'::jsonb` : messageId ? sql`parts - 0` : tables.message.parts;
  const hold = (tx: Pick<typeof db, "update">, notice?: true) => tx.update(tables.message).set({
      parts: sql`${JSON.stringify(canSendNotice ? boundRow([resultPart(text, reply.failure ? { failureNotice: true } : { eventTitle, notice })]) : [])}::jsonb || ${saved}`,
      status: "failed",
      ...(!reply.failure && { error: canSendNotice ? WHATSAPP_AWAITING_REPLY : WINDOW_CLOSED }),
      ...(status === "unknown" && { finishedAt: new Date() }),
    }).where(whereSql("message", where)).then(({ rowCount }) => ({ count: rowCount ?? 0 }));
  const { count, covered } = eventTitle && canSendNotice ? await db.transaction(async tx => {
    // Serialize the pending check and write only. Never hold a database lock during a provider request.
    await tx.select({ id: tables.chat.id }).from(tables.chat).where(eq(tables.chat.id, run.chatId)).for("update");
    const covered = !!await waitingNotice(run.chatId, tx);
    return { ...await hold(tx, covered ? undefined : true), covered };
  }) : { ...await hold(db), covered: false };
  if (!count) return;
  if (messageId) await withdrawNotice(id);
  deliveryChanged({ id, orgId: run.organizationId, userId: user?.id }, from, canSendNotice ? "awaiting_reply" : "failed", "window_closed", reply.failure);
  if (!canSendNotice || covered) return;

  let notice;
  try {
    await checkScheduledRecipient({
      orgId: run.organizationId, userId: user.id, memberId: run.chat.threadRootId,
      waUserId: reply.waUserId, threadId: run.chat.channelId,
    });
    const language = TEMPLATE_LANGUAGES[emailLocale(user.locale)];
    const template = {
      name: templateName, language,
      components: [{ type: "body", parameters: [{ type: "text", text: title.trim().replace(/\s+/g, " ") }] }],
    } satisfies WhatsAppTemplateMessage;
    try {
      notice = await sendTemplate(run.chat.channelId, template);
    } catch (error) {
      // Meta definitively rejected this language variant. Other failures keep the existing outcome.
      const { WhatsAppApiError } = await import("@chat-adapter/whatsapp");
      if (language === "en" || !(error instanceof WhatsAppApiError) || error.errorCode !== TEMPLATE_NOT_FOUND) throw error;
      notice = await sendTemplate(run.chat.channelId, { ...template, language: "en" });
    }
  } catch {
    await failPendingResult(id);
    return;
  }
  await recordScheduledMessage(notice.id, { id, notice: true }, state, reply.delivery);
}

const pendingResult = { role: "assistant", status: "failed", error: WHATSAPP_AWAITING_REPLY } as const;
const pendingFailure = { role: "assistant", status: "failed", RAW: (message) => sql`${message.parts} #> '{0,data,failureNotice}' = 'true'::jsonb` } satisfies Where<"message">;
const pending = { OR: [pendingResult, pendingFailure] };

function resultCutoff(now = new Date()) {
  return new Date(now.getTime() - RESULT_TTL);
}

export async function expireWhatsappScheduledResults(now = new Date()) {
  // StateAdapter expires keys on read. A missing status webhook would otherwise leave its payload on disk.
  await db.execute(sql`DELETE FROM chat_state_cache
    WHERE key_prefix LIKE 'whatsapp:%' AND (cache_key LIKE 'br-%' OR cache_key LIKE 'country-block:%' OR cache_key LIKE 'last-message:%') AND expires_at <= now()`);
  // Message copies from before the channel stopped keeping them. Only a new copy would have removed the expired ones.
  await db.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix LIKE 'whatsapp:%' AND expires_at <= now()`);
  await clearPendingResults({ createdAt: { lt: resultCutoff(now) } }, "expired");
}

function failPendingResult(id: string, reason: "notice_failed" | "expired" | "invalid_result" = "notice_failed") {
  return clearPendingResults({ id }, reason);
}

async function clearPendingResults(where: Where<"message">, reason: "notice_failed" | "expired" | "invalid_result") {
  const to = reason === "expired" ? "expired" : "failed";
  const cleared = await db.update(tables.message).set({ parts: [], error: WINDOW_CLOSED })
    .where(whereSql("message", { ...pendingResult, ...where })).returning(deliveryScope);
  for (const row of cleared) deliveryChanged(row, "awaiting_reply", to, reason);
  const notices = await db.update(tables.message).set({ parts: sql`parts - 0` })
    .where(whereSql("message", { ...pendingFailure, ...where })).returning(deliveryScope);
  for (const row of notices) deliveryChanged(row, "awaiting_reply", to, reason, true);
}

export async function deliverPendingScheduledResults(
  member: WhatsappMember,
  waUserId: string,
  threadId: string,
  deliver: (text: string) => Promise<TextReceipt>,
  state: Delivery["state"],
  now = new Date(),
) {
  const runs = await db.query.message.findMany({
    where: {
      ...pending,
      organizationId: member.organizationId,
      chat: { platform: "whatsapp", channelId: threadId, threadRootId: member.memberId },
      turn: { createdByUserId: member.userId },
    },
    columns: { id: true, parts: true, createdAt: true, turnId: true, chatId: true, error: true },
    with: { turn: { columns: { parts: true }, with: { occurrence: { columns: { id: true } } } } },
    orderBy: { seq: "asc" },
  });
  for (const run of runs) {
    const result = resultOf(run.parts);
    const trigger = scheduledTriggerOf(readParts(run.turn.parts));
    const title = result?.eventTitle ?? trigger?.title;
    if (result?.eventTitle) {
      const event = await db.query.eventHandlerRun.findFirst({
        where: { organizationId: member.organizationId, turnMessageId: run.turnId }, columns: { handlerId: true },
      });
      if (!event || !await db.query.eventHandler.findFirst({
        where: { id: event.handlerId, deliveryChannel: "chat", targetChatId: run.chatId, createdByUserId: member.userId, status: "active" },
        columns: { id: true },
      })) {
        await failPendingResult(run.id, "invalid_result");
        continue;
      }
    }
    if (!result?.text || !title || run.createdAt < resultCutoff(now)) {
      await failPendingResult(run.id, run.createdAt < resultCutoff(now) ? "expired" : "invalid_result");
      continue;
    }
    // Claim the result before the external send. An interrupted send has an unknown outcome and is never replayed.
    const { count } = await db
      .update(tables.message)
      .set(
        result.failureNotice ? { parts: sql`parts - 0` } : { status: "unknown", error: null, finishedAt: null, parts: [] },
      )
      .where(whereSql("message", { id: run.id, ...(result.failureNotice ? pendingFailure : pendingResult) }))
      .then(({ rowCount }) => ({ count: rowCount ?? 0 }));
    if (!count) continue;
    const scope = { id: run.id, orgId: member.organizationId, userId: member.userId };
    const text = result.failureNotice ? result.text : `${title}\n\n${result.text}`;
    let sent;
    try {
      await checkScheduledRecipient({ ...member, orgId: member.organizationId, waUserId, threadId });
      sent = await deliver(text);
    } catch (error) {
      const reason = await sendFailure(error);
      if (result.failureNotice || (reason.startsWith("whatsapp_send_failed") && !reason.startsWith("whatsapp_send_failed http=4"))) {
        // A send without a receipt is ambiguous. The existing claim prevents replay.
        if (!result.failureNotice) await markDeliveryUnknown(run.id, "whatsapp");
        deliveryChanged(scope, "awaiting_reply", !result.failureNotice || reason === "whatsapp_send_failed" ? "unknown" : "failed", "send_failed", result.failureNotice);
      } else if (reason.startsWith("whatsapp_send_failed http=")) {
        await failScheduledRun(run.id, reason, async (text) => {
          deliveryChanged(scope, "awaiting_reply", "failed", "send_failed");
          await checkScheduledRecipient({ ...member, orgId: member.organizationId, waUserId, threadId });
          await deliver(text);
        }, result.text);
      } else if ((await withholdScheduledRun(run.id, reason, result.text)).count) {
        deliveryChanged(scope, "awaiting_reply", "failed", "send_failed");
      }
      continue;
    }
    const runId = run.turn.occurrence?.id;
    if (result.failureNotice) {
      await updateStopNotice(runId, threadId, !undelivered(run.error ?? ""));
      deliveryChanged(scope, "awaiting_reply", "resent", "recipient_replied", true);
      continue;
    }
    const finished = await finishScheduledRun(run.id, null, [sentPart(sent.messageId, text)]);
    if (finished.count) deliveryChanged(scope, "awaiting_reply", "resent", "recipient_replied");
    await updateStopNotice(runId, threadId, trigger?.taskOutcome === "partial" || trigger?.taskOutcome === "blocked");
    await recordScheduledMessage(sent.messageId, run.id, state);
  }
}

async function sendFailure(error: unknown): Promise<string> {
  if (error instanceof RefusedDelivery) error = error.cause;
  // The bridge and the workflow can load different copies of the adapter.
  if (error instanceof Error && error.name === "WhatsAppApiError" && "status" in error && typeof error.status === "number") {
    if ("errorCode" in error && error.errorCode === REENGAGEMENT_CODE) return WINDOW_CLOSED;
    return `whatsapp_send_failed http=${error.status}`;
  }
  return error instanceof Error && /^whatsapp_[a-z_]+$/.test(error.message) ? error.message : "whatsapp_send_failed";
}

function sentPart(messageId: string, text: string): MessagePart {
  return {
    type: "tool-post_message", toolCallId: messageId, state: "output-available", input: { message: text }, output: { ok: true },
  };
}

function resultPart(text: string, options: { messageId?: string; failureNotice?: true; eventTitle?: string; notice?: true } = {}) {
  return { type: "data-whatsapp-scheduled-result", data: { text, ...options } } as const;
}

function resultOf(parts: unknown) {
  return readParts(parts).find((part) => part.type === "data-whatsapp-scheduled-result")?.data;
}
