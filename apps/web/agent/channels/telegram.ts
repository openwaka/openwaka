import { installReminderHistory } from "../lib/recent-reminders";
import { AsyncLocalStorage } from "node:async_hooks";
import { approvalShown, installApprovalSteering, messageTime } from "../lib/approval-steer";
import { audioFile } from "../lib/audio-file";
import { approvalWaits } from "../lib/waiting-approvals";
import { eventRunLive, settleChatEventRun, silentEvent } from "../lib/event-dispatch";
import { startLinkedTurn, type LinkedTurn } from "../lib/first-question";
import { postLinkReply, recordLinkWelcome } from "../lib/channel-welcome";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { agentActor, approvalPresentation } from "../lib/product-events";
import { db, telegramMemberOf, type MessagePart } from "@waka/db";
import { sql } from "drizzle-orm";
import { POST, type ChannelEventContext, type RouteHandlerArgs } from "eve/channels";
import { telegramChannel, telegramContinuationToken, type TelegramChannelContext, type TelegramChannelState, type TelegramHandle } from "eve/channels/telegram";
import { call } from "eve/events";
import { offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";

import { offeredBudget } from "../../lib/aisa-choices";
import { recordAiReadiness } from "../../lib/ai-readiness";
import { withWebhookEvent } from "../../lib/event-log";
import { updateStopNotice } from "../../lib/stopped-runs";
import { TELEGRAM_WEBHOOK_PATH, telegramBotToken, telegramWebhookSecret, validTelegramWebhook } from "../../lib/telegram-bot";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { splitDetails } from "@waka/protocol/approval-details";
import { declineUnshown, showDetails } from "../lib/approval-details";
import {
  buildLocalizedTelegramApproval,
  clearTrackedInteractions,
  extractPlainMessageText,
  formatTelegramSettledApproval, settledAlwaysApprove,
  interactionLocale,
  resolveTypedApprovalInput,
  trackOpenedInteraction,
  trackSettledInteraction,
  type ApprovalOption,
  type TelegramHitlState,
} from "../lib/approval-ux";
import { telegramBatchClick, telegramBatchControls, telegramBudgetSelection, telegramAlwaysSelection } from "../lib/batch-channel-controls";
import { batchRows, selectedIndices } from "@waka/protocol/batch-selection";
import { creditNotice, lowCreditNotice, lowCreditScope } from "../lib/credit-notice";
import { deliverFinalReply, fetchFinalReply, RefusedDelivery } from "../lib/final-reply";
import { CONTINUED_RUN, giveBackContinuedRun, privateChatBusy, sendReply } from "../lib/continued-run";
import { failScheduledRun, finishScheduledRun, markDeliveryUnknown, unfinishedRunLine, withholdScheduledRun } from "../lib/scheduled-result";
import { answerScheduledBudget, hasScheduledCard, privateChatInput, scheduledOutcome, showScheduledBudget } from "../lib/scheduled-budget";
import { scheduledSessionAddress } from "../lib/scheduled-run";
import { currentTelegramLink, telegramAuth, verifyTelegramScheduledRun } from "../lib/telegram-auth";
import {
  clearTelegramProgress, handleTelegramCallProgress, handleTelegramCallRequested, handleTelegramContentCompleted,
  handleTelegramContentDelta, handleTelegramTurnStarted, isScheduledTelegramTurn, resetTelegramProgressForInteraction,
  type TelegramProgressState,
} from "../lib/telegram-progress";
import { telegramIntake } from "../lib/telegram-intake";
import type { SignInScope } from "../lib/connector-sign-in";
import { parseSignInTarget, resolveSignInLocale, signInClass, signInProvider } from "../lib/slack-sign-in";
import {
  connectedAccount, signInCard, signInEndedCard, signInEnding, signInLocale, signInMember, signInRetryPage, type SignInMember,
} from "../lib/telegram-sign-in";
import type { Locale } from "../../lib/locale";
import { memberScope, record } from "../lib/tool-support";
import { applySkillCommand } from "../lib/skill-command";
import { turnFailureNotice } from "../lib/turn-failure";

type ChannelState = TelegramChannelState & TelegramHitlState & {
  telegramProgress?: TelegramProgressState;
  callbackMessageId?: string;
  /** Sign-in cards Waka posted, by eve interaction ID (see telegram-sign-in.ts). `provider` is absent when linking a chat app. */
  connectorSignIns?: Record<string, {
    /** The sign-in link, for a card that stays open after its turn moved on. */
    url?: string;
    messageId: string; provider?: string; serviceName: string; scope: SignInScope; connectionId?: string; openedAt: string;
    locale: Locale; member: SignInMember | null;
  }>;
};

function progressContext({ channel, session }: ChannelEventContext<TelegramChannelContext>) {
  const auth = session.auth.current;
  return {
    state: channel.state as ChannelState, telegram: channel.telegram, auth,
    isLinked: () => currentTelegramLink(auth, channel.telegram.chatId),
  };
}

const noticeThread = (address: string) => "telegram:" + address;

export async function deliverScheduledTelegram(
  auth: { authenticator: string; attributes: Record<string, unknown> }, segmentId: string, text: string, key: string,
  chatId: string, post: (text: string) => Promise<{ id: string }>,
) {
  const { eventRunId } = auth.attributes;
  if (typeof eventRunId === "string" && !await eventRunLive(eventRunId, segmentId)) return;
  if (!await verifyTelegramScheduledRun(auth, chatId, segmentId)) {
    await withholdScheduledRun(segmentId, "telegram_not_linked", text);
    return;
  }
  const { line, stopped } = await unfinishedRunLine(segmentId, false, "chat");
  try {
    const { id } = await deliverFinalReply("telegram", async () => {
      const sent = await post(text + line);
      if (!sent.id) throw new Error("Telegram returned no message ID");
      return sent;
    }, undefined, agentActor(auth, key), eventRunId ? "rate-limit" : "scheduled");
    const part: MessagePart = {
      type: "tool-post_message", toolCallId: id, state: "output-available", input: { text }, output: { ok: true },
    };
    await finishScheduledRun(segmentId, null, [part]);
    await updateStopNotice(auth.attributes.scheduledOccurrenceId, noticeThread(telegramContinuationToken({ chatId })), stopped);
  } catch (error) {
    if (!eventRunId && !(error instanceof RefusedDelivery)) return markDeliveryUnknown(segmentId, "telegram");
    await failScheduledRun(segmentId, "telegram_send_failed", async (notice) => {
      if (await verifyTelegramScheduledRun(auth, chatId, segmentId, "failed")) await post(notice);
    }, text);
  }
}

function postTelegramWelcome(telegram: TelegramHandle, text: string) {
  return deliverFinalReply("telegram", () => telegram.post(text));
}

// Eve builds the input after onMessage. Keep its replacement local to this webhook's dispatch.
type LinkDispatch = { wake?: { turn: LinkedTurn; telegram: TelegramHandle } };
const dispatch = new AsyncLocalStorage<LinkDispatch>();

const bridge = telegramChannel({
  credentials: {
    botToken() {
      const token = telegramBotToken();
      if (!token) throw new Error("Telegram is not configured");
      return token;
    },
    webhookVerifier: (request) => validTelegramWebhook(request),
  },
  api: {
    async fetch(input, init) {
      try {
        return await fetchFinalReply(input, init);
      } catch {
        throw new Error("Telegram Bot API request failed");
      }
    },
  },
  turnPolicy: "steer",
  async onMessage({ telegram }, message) {
    const intake = await telegramIntake(message);
    if (!intake) return null;
    if ("reply" in intake) {
      if (intake.welcome) await postLinkReply("telegram", intake.welcome, () => postTelegramWelcome(telegram, intake.reply));
      else await telegram.post(intake.reply);
      return null;
    }
    if (intake.wake) dispatch.getStore()!.wake = { turn: intake.wake, telegram };
    await telegram.startTyping().catch(() => undefined);
    return { auth: telegramAuth(intake.member, intake.telegramUserId) };
  },
  events: {
    async "turn.started"(_, ctx) {
      const progress = progressContext(ctx);
      const locale = isScheduledTelegramTurn(progress.auth) ? "en" : await signInLocale(signInMember(progress.auth?.attributes));
      await handleTelegramTurnStarted(progress, locale);
    },
    "call.requested": (event, ctx) => handleTelegramCallRequested(event, progressContext(ctx)),
    "call.progress": (event, ctx) => handleTelegramCallProgress(event, {
      ...progressContext(ctx), call: call(ctx.view, event.data.callId),
    }),
    "content.delta": (event, ctx) => handleTelegramContentDelta(event, progressContext(ctx)),
    async "content.completed"(event, ctx) {
      await handleTelegramContentCompleted(event, progressContext(ctx));
      const { data } = event;
      const { channel, session } = ctx;
      if (data.kind !== "text" || data.phase !== "reply" || typeof data.value !== "string" ||
          !data.value.trim() || data.interrupted) return;
      const text = data.value;
      const auth = session.auth.current;
      const segmentId = auth?.attributes.scheduledSegmentId;
      const chatId = channel.telegram.chatId;
      if (auth && typeof segmentId === "string") {
        await deliverScheduledTelegram(auth, segmentId, text, session.id + ":" + data.partId, chatId, value => channel.telegram.post(value));
      } else if (await currentTelegramLink(auth, chatId)) {
        await deliverFinalReply("telegram", () => channel.telegram.post(text), {
          userId: auth?.attributes.userId,
          post: async (notice) => {
            if (await currentTelegramLink(auth, chatId)) await channel.telegram.post(notice);
          },
        }, agentActor(auth, session.id + ":" + data.partId));
      }
    },
    async "turn.settled"({ data }, { channel, session, view }) {
      clearTelegramProgress(channel.state as ChannelState);
      clearTrackedInteractions(channel.state as ChannelState);
      const auth = session.auth.current;
      if (auth?.attributes.eventRunId) return settleChatEventRun(auth.attributes, data.outcome === "completed", silentEvent(auth.attributes, view, data.turnId));
      const chatId = channel.telegram.chatId;
      if (data.outcome === "completed") {
        await recordAiReadiness(null).catch(() => console.warn("Could not clear AI Gateway readiness"));
        const scope = lowCreditScope(auth);
        const notice = scope && await currentTelegramLink(auth, chatId) && await lowCreditNotice(data, scope, { sessionId: session.id });
        if (notice) await channel.telegram.post(notice).catch(() => console.warn("Could not send the low-credit notice"));
        return;
      }
      const segmentId = auth?.attributes.scheduledSegmentId;
      if (auth && typeof segmentId === "string") {
        await failScheduledRun(segmentId, data.error?.code ?? "eve_turn_cancelled", async (text, { stopped }) => {
          if (!await verifyTelegramScheduledRun(auth, chatId, segmentId, "failed")) return;
          await channel.telegram.post(text);
          await updateStopNotice(auth.attributes.scheduledOccurrenceId, noticeThread(telegramContinuationToken({ chatId })), stopped);
        }, undefined, "chat");
        return;
      }
      await giveBackContinuedRun({ session, view }, data.turnId, noticeThread(telegramContinuationToken({ chatId })));
      if (await currentTelegramLink(auth, chatId)) {
        const notice = await creditNotice(data, memberScope({ current: auth }), { view, sessionId: session.id }) ??
          await turnFailureNotice(data);
        if (notice) await channel.telegram.post(notice);
      }
    },
    async "session.ended"({ data }, { channel, session }) {
      clearTelegramProgress(channel.state as ChannelState);
      clearTrackedInteractions(channel.state as ChannelState);
      const auth = session.auth.current ?? session.auth.initiator;
      if (auth?.attributes.scheduledOccurrenceId || !await currentTelegramLink(auth, channel.telegram.chatId)) return;
      const notice = await turnFailureNotice(data, true);
      if (notice) await channel.telegram.post(notice);
    },
  },
});

const route = bridge.routes.find((candidate) => candidate.transport !== "websocket");
if (!route) throw new Error("Eve Telegram webhook route is missing");
const handleUpdate = route.handler;

async function webhook(request: Request, args: RouteHandlerArgs<TelegramChannelState>) {
  const received = Date.now();
  if (!telegramWebhookSecret()) return new Response("Telegram is not configured", { status: 503 });
  if (!validTelegramWebhook(request)) return new Response("unauthorized", { status: 401 });
  const update = record(await request.clone().json().catch(() => null));
  // Eve 1.31 handles documents but skips native voice and audio fields. Reuse its authenticated file download.
  const incoming = record(update?.message);
  const voice = record(incoming?.voice);
  const audio = voice ?? record(incoming?.audio);
  // Telegram distinguishes a voice note from a music upload and identifies forwarded messages.
  const ownVoice = voice && !incoming?.document && !incoming?.audio && !incoming?.forward_origin &&
    !incoming?.forward_date && !incoming?.forward_from && !incoming?.forward_from_chat && !incoming?.forward_sender_name &&
    !incoming?.is_automatic_forward && !incoming?.via_bot && !incoming?.sender_chat;
  if (incoming && !incoming.document && typeof audio?.file_id === "string" && audio.file_id) {
    incoming.document = {
      ...audio, file_name: audio.file_name ?? (voice ? "voice.ogg" : "audio.mp3"),
      mime_type: audio.mime_type ?? (voice ? "audio/ogg" : "audio/mpeg"),
    };
    request = new Request(request, { body: JSON.stringify(update) });
  }
  const callback = record(update?.callback_query);
  let callbackAuth: ReturnType<typeof telegramAuth> | undefined;
  let callbackMessageId: string | undefined;
  if (callback) {
    const message = record(callback.message);
    const chat = record(message?.chat);
    const sender = record(callback.from);
    if (chat?.type !== "private" || typeof sender?.id !== "number" || sender.id !== chat.id ||
        sender.is_bot === true || typeof message?.message_id !== "number") return new Response("ok");
    const userId = String(sender.id);
    const member = await telegramMemberOf(userId);
    if (!member) return new Response("ok");
    const scheduled = typeof callback.data === "string" && /^(run-[a-f0-9]{32}):(continue|stop-here|once|always|dont-allow)$/.exec(callback.data);
    if (scheduled) {
      await answerScheduledBudget(scheduled[1]!, scheduled[2]!, { channel: "waka-telegram", ...member });
      return new Response("ok");
    }
    const click = telegramBatchClick(callback.data);
    callbackAuth = telegramAuth(member, userId, click ? { batchInteraction: click.interactionId, batchSelection: click.selected.join(",") || "NONE" } : telegramBudgetSelection(callback.data) ?? telegramAlwaysSelection(callback.data) ?? {});
    callbackMessageId = String(message.message_id);
  }

  const idempotencyKey = typeof update?.update_id === "number" ? String(update.update_id) : undefined;
  const current: LinkDispatch = {};
  return dispatch.run(current, () => handleUpdate(request, {
    ...args,
    waitUntil(task) {
      // Eve catches dispatch errors internally, including errors before it calls send.
      args.waitUntil(task.finally(async () => {
        const pending = current.wake;
        if (!pending) return;
        recordLinkWelcome("telegram", pending.turn.welcome, "failed");
        await postTelegramWelcome(pending.telegram, pending.turn.fallback).catch(() => console.warn("Could not send the link fallback"));
      }));
    },
    from(address) {
      return {
        ...args.from(address),
        async send(message, options) {
          const pending = current.wake;
          if (pending) {
            current.wake = undefined;
            const { turn, telegram } = pending;
            return startLinkedTurn("telegram", turn, async () => {
              const destination = linkAddress(address, options.auth);
              const input = await applySkillCommand(turn.text, options.auth?.attributes.orgId, "telegram");
              return args.from(destination).send(input, { ...options, context: [turn.context], idempotencyKey });
            }, text => postTelegramWelcome(telegram, text));
          }
          const input = await applySkillCommand(message, options.auth?.attributes.orgId, "telegram");
          const { answer, turnPolicy } = await privateChatInput(options.auth, extractPlainMessageText(message));
          if (answer) return answer;
          const destination = linkAddress(address, options.auth);
          const { message_id: messageId, date } = record(update?.message) ?? {};
          const sentAt = typeof date === "number" ? date * 1_000 : undefined;
          const send = (chosen: typeof options) => args.from(destination).send(input, {
            ...chosen, turnPolicy, idempotencyKey,
            ...(typeof input !== "string" && input.some(part => part.type === "file" && audioFile(part)) && { metadata: {
              ...chosen.metadata, voiceSources: [ownVoice ? "sender" : "attachment"],
            } }),
            state: { ...chosen.state, ...messageTime(received, sentAt) },
          });
          return typeof messageId === "number" && sentAt !== undefined ? sendReply(options, {
            // Intake admits only the person's own private chat.
            channel: "telegram", thread: noticeThread(address), messageId: String(messageId), shared: false, sentAt,
          }, async () => answer === null || privateChatBusy(options.auth, () => args.resolveSession(destination)), send) : send(options);
        },
        respond(answers, options) {
          if (!callbackAuth) throw new Error("Telegram callback requires a linked member");
          const state = { ...options.state, callbackMessageId };
          return args.from(linkAddress(address, callbackAuth)).respond(answers, { ...options, auth: callbackAuth, state });
        },
      };
    },
    resolveSession: (address) => callbackAuth
      ? args.resolveSession(linkAddress(address, callbackAuth))
      : Promise.resolve(undefined),
  }));
}

function linkAddress(address: string, auth: { attributes: Record<string, unknown> } | null) {
  const attrs = auth?.attributes;
  if (typeof attrs?.memberId !== "string" || typeof attrs.telegramBoundAt !== "string") {
    throw new Error("Telegram session requires a linked member");
  }
  return JSON.stringify([address, attrs.memberId, attrs.telegramBoundAt]);
}

// Eve assigns short button IDs within each session. Match the original Telegram message too,
// so a button from an old session cannot answer a new prompt with the same short ID.
// Exact option labels and numbers also answer the current prompt.
type TelegramAdapter = {
  deliver(
    payload: { answers?: readonly { interactionId: string }[]; message?: unknown; context?: readonly string[]; state?: Partial<ChannelState> },
    ctx: { state: ChannelState; telegram?: TelegramHandle },
  ): unknown;
};
const adapter = (bridge as typeof bridge & { adapter: TelegramAdapter }).adapter;
const originalDeliver = adapter.deliver;
adapter.deliver = async (payload, ctx) => {
  const answer = payload.answers?.[0]?.interactionId;
  const prefix = "telegram_callback:";
  // Eve delivers the synthetic callback first (`telegram_callback:<messageId>:<callbackData>`)
  // and its resolved interaction answer again.
  if (answer?.startsWith(prefix)) {
    const rest = answer.slice(prefix.length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return;
    const embeddedMessageId = rest.slice(0, sep);
    const callbackData = rest.slice(sep + 1);
    const webhookMessageId = payload.state?.callbackMessageId;
    if (webhookMessageId && webhookMessageId !== embeddedMessageId) return;
    const messageId = webhookMessageId ?? embeddedMessageId;
    const always = telegramAlwaysSelection(callbackData);
    if (always) {
      const pending = ctx.state.wakaPendingApprovals?.[always.alwaysApprove];
      if (!messageId || pending?.messageId !== messageId || !offeredAlwaysApprove(pending.prompt)) return;
      return { answers: [{ interactionId: pending.interactionId, optionId: "approve" }], context: payload.context };
    }
    const budget = telegramBudgetSelection(callbackData);
    if (budget) {
      const pending = ctx.state.wakaPendingApprovals?.[budget.budgetInteraction];
      if (!messageId || pending?.messageId !== messageId || offeredBudget(pending.prompt)?.micros !== Number(budget.budgetMicros)) return;
      return { answers: [{ interactionId: pending.interactionId, optionId: "approve" }], context: payload.context };
    }
    const click = telegramBatchClick(callbackData);
    if (click) {
      const pending = ctx.state.wakaPendingApprovals?.[click.interactionId];
      const card = pending && batchRows(pending.prompt);
      if (!pending || !card || !messageId || pending.messageId !== messageId) return;
      if (!ctx.telegram || click.selected.some(index => index > card.rows.length)) return;
      const key = JSON.stringify([ctx.telegram.chatId, messageId]);
      const current = click.selected;
      const value = current.join(",");
      // Eve may replay a deliver hook or ignore a delivery that only toggles a button.
      // Serialize clicks against the last keyboard we showed, including across workflow resumes.
      if (click.op === "send" || click.op === "deny") {
        const row = await db.execute(sql`SELECT 1 FROM chat_state_cache
          WHERE key_prefix = 'telegram-batch-selection' AND cache_key = ${key} AND value = ${value}`, "objects");
        if (!row.length || click.op === "send" && !current.length) return;
        return { answers: [{ interactionId: pending.interactionId, optionId: click.op === "send" ? "approve" : "deny" }], context: payload.context };
      }
      const index = Number(click.op);
      if (index > card.rows.length) return;
      const selected = current.includes(index) ? current.filter(i => i !== index) : [...current, index].sort((a, b) => a - b);
      const updated = telegramBatchControls(pending.prompt, pending.interactionId, pending.locale, selected)!;
      const telegram = ctx.telegram;
      await db.transaction(async tx => {
        const rows = await tx.execute(sql`UPDATE chat_state_cache SET value = ${selected.join(",")}
          WHERE key_prefix = 'telegram-batch-selection' AND cache_key = ${key} AND value = ${value} RETURNING cache_key`, "objects");
        if (rows.length) await telegram.editMessageText({ messageId, text: updated.text, replyMarkup: updated.reply_markup });
      });
      return;
    }
    const interactionId = ctx.state.hitlCallbacks?.[callbackData]?.interactionId;
    if (!messageId || !interactionId || ctx.state.hitlPrompts?.[interactionId]?.messageId !== messageId) return;
  }
  if (!payload.answers?.length && payload.message !== undefined) {
    const typed = resolveTypedApprovalInput(ctx.state, extractPlainMessageText(payload.message));
    if (typed.kind === "answer") {
      // Eve adds the chat and message IDs of every typed message as context. Without the text, the model would read that as an empty message.
      return { answers: [typed.answer] };
    }
    if (typed.kind === "ambiguous") {
      await ctx.telegram?.post(typed.hint).catch(() => console.error("Telegram multi-approval hint delivery failed"));
      return undefined;
    }
  }
  return originalDeliver(payload, ctx);
};

// Connector and chat app sign-ins, and approvals, get Waka's localized cards; every other interaction keeps eve's rendering.
type InteractionEvent = {
  data: {
    interactionId: string;
    outcome?: string;
    reason?: string;
    response?: { text?: string };
    subject?: object;
    request?: {
      kind?: string;
      prompt?: string;
      options?: readonly ApprovalOption[];
      signIn?: { name?: string; displayName?: string; url?: string; instructions?: string; waitsOn?: unknown };
    };
  };
};
type InteractionContext = {
  state: ChannelState;
  session?: { id: string; auth: { current?: import("eve/context").SessionAuthContext | null } };
  telegram: TelegramHandle;
  view?: unknown;
};
type InteractionHandler = (event: InteractionEvent, ctx: InteractionContext) => Promise<void>;
const handlers = adapter as unknown as Record<"interaction.opened" | "interaction.settled", InteractionHandler | undefined>;
const defaultOpened = handlers["interaction.opened"];
const defaultSettled = handlers["interaction.settled"];
handlers["interaction.opened"] = async (event, ctx) => {
  resetTelegramProgressForInteraction(ctx.state);
  const { interactionId, request, subject } = event.data;
  if (request && ctx.session && hasScheduledCard(ctx.session.auth?.current, request) && isScheduledTelegramTurn(ctx.session.auth?.current)) {
    if (ctx.telegram.chatId !== ctx.session.auth.current?.attributes.telegramUserId) return;
    return showScheduledBudget(ctx.session, interactionId, async (card, id, locale) => {
      const rendered = buildLocalizedTelegramApproval({}, id, card, locale);
      const sent = await ctx.telegram.post({ text: rendered.text, reply_markup: rendered.reply_markup });
      if (!sent.id) throw new Error("Missing Telegram card receipt");
      trackOpenedInteraction(ctx.state, { interactionId, kind: "budget", messageId: sent.id }, locale);
      ctx.state.wakaPendingApprovals![interactionId]!.prompt = rendered.text;
    }, { request, subject });
  }
  if ((request?.kind === "approval" || request?.kind === "budget") && typeof request.prompt === "string") {
    const known = ctx.state.wakaPendingApprovals?.[interactionId];
    if (known && (known.shownAt || !known.details)) return;
    const attrs = ctx.session?.auth?.current?.attributes;
    const locale = request.kind === "budget"
      ? await interactionLocale(request, attrs)
      : inferApprovalLocale(request.prompt, await signInLocale(signInMember(attrs)));
    const { card: prompt, details } = splitDetails(request.prompt);
    const callId = subject && "callId" in subject ? String(subject.callId) : undefined;
    const track = (prompt: string, messageId?: string, shownAt?: number) => trackOpenedInteraction(
      ctx.state, { interactionId, kind: request.kind, prompt, options: request.options, messageId, subject, shownAt }, locale);
    const send = async (text: string) => (await ctx.telegram.post({ text })).id;
    if (details.length && !await showDetails(ctx.session, { interactionId, callId, locale }, details, send)) return track(request.prompt);
    const card = buildLocalizedTelegramApproval(
      ctx.state,
      interactionId,
      { kind: request.kind, prompt, options: request.options },
      locale,
    );
    const batch = batchRows(prompt);
    const rendered = batch ? telegramBatchControls(prompt, interactionId, locale, selectedIndices("ALL", batch.rows.length)!)! : card;
    let messageId: string | undefined, shownAt: number | undefined;
    try {
      const sent = await ctx.telegram.post({ text: rendered.text, reply_markup: rendered.reply_markup });
      if (sent.id) {
        messageId = sent.id;
        shownAt = Date.now();
        approvalShown(ctx.state, ctx.session, interactionId, locale);
        approvalPresentation(ctx.session?.auth?.current?.attributes, "telegram", interactionId);
        await approvalWaits(ctx.session, { interactionId, channel: "telegram", title: rendered.text });
        if (batch) {
          const key = JSON.stringify([ctx.telegram.chatId, messageId]);
          await db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value)
            VALUES ('telegram-batch-selection', ${key}, ${selectedIndices("ALL", batch.rows.length)!.join(",")})
            ON CONFLICT DO NOTHING`);
        }
        ctx.state.hitlPrompts = {
          ...ctx.state.hitlPrompts,
          [interactionId]: { messageId: sent.id, text: card.text, options: card.options },
        };
      }
    } catch {
      console.error("Telegram approval card delivery failed");
    }
    track(details.length ? request.prompt : card.text, messageId, shownAt);
    if (details.length && !messageId) await declineUnshown(ctx.session, { interactionId, callId, locale }, send);
    return;
  }

  const signIn = request?.kind === "sign-in" ? request.signIn : undefined;
  const target = parseSignInTarget(signIn?.name);
  if (!signIn?.url || !target || ctx.telegram.chatType !== "private" || signIn.waitsOn !== undefined ||
      (subject && "responseId" in subject)) {
    trackOpenedInteraction(
      ctx.state,
      { interactionId, kind: request?.kind, prompt: request?.prompt, options: request?.options },
      "en",
    );
    return defaultOpened?.(event, ctx);
  }
  if (ctx.state.connectorSignIns?.[interactionId]) return;
  // Kept with the card: the turn that settles it may run under another auth (the web callback resumes it).
  const member = signInMember(ctx.session?.auth?.current?.attributes);
  const connector = target.kind === "connector" ? target : undefined;
  const scope = target.kind === "chat-app" ? "choose" : target.scope;
  const serviceName = signIn.displayName ?? signInProvider(target);
  // The instructions are already in the chat's language; the account setting is only a fallback.
  const locale = resolveSignInLocale(signIn.instructions, target, serviceName, await signInLocale(member));
  const openedAt = new Date().toISOString();
  try {
    const { id } = await ctx.telegram.post(signInCard({ locale, scope, service: serviceName, url: signIn.url, instructions: connector ? undefined : signIn.instructions }));
    if (member) captureProductEvent("waka_connection_prompt_presented", { ...member, source: "agent", key: interactionId }, {
      ...signInClass(target), source_surface: "telegram",
    });
    ctx.state.connectorSignIns = {
      ...ctx.state.connectorSignIns, [interactionId]: {
        messageId: id, ...(connector && { provider: connector.service }), serviceName, scope, ...(connector?.connectionId && { connectionId: connector.connectionId }),
        openedAt, locale, member, url: signIn.url,
      },
    };
  } catch {
    console.error("Telegram connector sign-in card delivery failed");
  }
};
handlers["interaction.settled"] = async (event, ctx) => {
  const { interactionId, outcome } = event.data;
  const approval = trackSettledInteraction(ctx.state, interactionId);
  if (approval) {
    if (ctx.state.hitlPrompts?.[interactionId]) {
      const rest = Object.fromEntries(Object.entries(ctx.state.hitlPrompts).filter(([id]) => id !== interactionId));
      ctx.state.hitlPrompts = Object.keys(rest).length ? rest : undefined;
    }
    if (approval.messageId) {
      if (batchRows(approval.prompt)) {
        await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'telegram-batch-selection'
          AND cache_key = ${JSON.stringify([ctx.telegram.chatId, approval.messageId])}`);
      }
      const scheduled = ctx.session && isScheduledTelegramTurn(ctx.session.auth?.current) && approval.kind === "budget";
      const text = scheduled ? approval.prompt + "\n\n" + await scheduledOutcome({ session: ctx.session!, view: ctx.view as Parameters<typeof scheduledOutcome>[0]["view"] }, interactionId, event.data.response?.text, approval.locale)
        : formatTelegramSettledApproval(approval.prompt, outcome === "withdrawn" && event.data.reason === "superseded-by-message" ? event.data.reason : outcome, approval.locale, undefined, approval.kind, await settledAlwaysApprove(ctx, approval, outcome));
      await ctx.telegram.editMessageText({
        messageId: approval.messageId,
        replyMarkup: { inline_keyboard: [] },
        text,
      }).catch(() => console.warn("Telegram approval status edit failed"));
    }
    return;
  }
  const card = ctx.state.connectorSignIns?.[interactionId];
  if (!card) {
    // Eve resumes typing after a native sign-in. Scheduled runs may still need the card edit.
    const scheduled = isScheduledTelegramTurn(ctx.session?.auth?.current);
    return defaultSettled?.(event, scheduled ? { ...ctx, telegram: { ...ctx.telegram, startTyping: async () => {} } } : ctx);
  }
  ctx.state.connectorSignIns = Object.fromEntries(Object.entries(ctx.state.connectorSignIns ?? {}).filter(([id]) => id !== interactionId));
  const { member, locale } = card;
  const ending = signInEnding(outcome ?? "failed");
  const account = ending === "connected" && member && card.provider
    ? await connectedAccount(member, { service: card.provider, scope: card.scope, connectionId: card.connectionId }, new Date(card.openedAt))
    : null;
  const ended = signInEndedCard({ locale, scope: card.scope, service: card.serviceName, ending, account,
    url: ending === "later" ? card.url : signInRetryPage(ending, card.provider, member) });
  try {
    if (!card.messageId) throw new Error("no message");
    const edited = await ctx.telegram.request("editMessageText", { chat_id: ctx.telegram.chatId, message_id: Number(card.messageId), ...ended });
    if (!edited.ok) throw new Error("edit failed");
  } catch {
    await ctx.telegram.post(ended).catch(() => console.error("Telegram connector sign-in status delivery failed"));
  }
  if (ending === "connected" && !isScheduledTelegramTurn(ctx.session?.auth?.current)) {
    await ctx.telegram.startTyping().catch(() => undefined);
  }
};

installApprovalSteering(adapter);
installReminderHistory(adapter);
Object.assign(adapter, { preserveAuthAttributes: [CONTINUED_RUN] });

export default {
  ...bridge,
  routes: [POST(TELEGRAM_WEBHOOK_PATH, withWebhookEvent("telegram", webhook))],
  async receive(input, ctx) {
    const occurrence = input.auth?.attributes.scheduledOccurrenceId;
    if (typeof occurrence !== "string" || !telegramWebhookSecret()) throw new Error("telegram_not_configured");
    // Conversation-mode scheduled turns share the linked member's Telegram session; task-mode runs (every team run) stay isolated.
    return bridge.receive!(input, {
      ...ctx,
      from: (address) => ctx.from(scheduledSessionAddress("telegram", address, input.auth)),
    });
  },
} satisfies typeof bridge;
