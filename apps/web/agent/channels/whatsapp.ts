import { eventRunLive, settleChatEventRun, silentEvent } from "../lib/event-dispatch";
import { postLinkReply } from "../lib/channel-welcome";
import { agentActor } from "../lib/product-events";
import { createPostgresState } from "@chat-adapter/state-pg";
import { createWhatsAppAdapter } from "@chat-adapter/whatsapp";
import { db, readWhatsappSettings, whatsappKeyPrefix, whatsappLinkedMemberOf, whatsappMemberOf, whatsappSenderAiChatAvailable, type WhatsappMember, type WhatsappSettings } from "@waka/db";
import { Actions, Button, Card, CardText, NotImplementedError, ThreadImpl, type FileUpload, type Message, type PostableMarkdown, type Thread } from "chat";
import { GET, POST, type RouteHandlerArgs } from "eve/channels";
import { chatSdkChannel, messageContentOf } from "eve/channels/chat-sdk";

import { recordAiReadiness } from "../../lib/ai-readiness";
import { withWebhookEvent } from "../../lib/event-log";
import { clearTrackedInteractions, extractPlainMessageText, type ApprovalUxState } from "../lib/approval-ux";
import { whatsappAlwaysSelection, whatsappBudgetSelection } from "../lib/batch-channel-controls";
import { CONTINUED_RUN, giveBackContinuedRun, privateChatBusy, sendReply } from "../lib/continued-run";
import { creditNotice, lowCreditNotice, lowCreditScope } from "../lib/credit-notice";
import { deliverFinalReply, fetchFinalReply } from "../lib/final-reply";
import { keepFirstQuestion, runFirstQuestion, takeFirstQuestion, type FirstQuestionOffer } from "../lib/first-question";
import type { SessionIdentity } from "../lib/identity";
import { deliverPendingScheduledResults, notifyWhatsappScheduledFailure, recordScheduledReply, recordWindowClosedStatuses } from "../lib/scheduled-delivery";
import { answerScheduledBudget, privateChatInput } from "../lib/scheduled-budget";
import { scheduledSessionAddress } from "../lib/scheduled-run";
import { installPlainSignIns } from "../lib/plain-sign-in";
import { memberScope, type MemberAuth } from "../lib/tool-support";
import { applySkillCommand } from "../lib/skill-command";
import { turnFailureNotice } from "../lib/turn-failure";
import { messageTime } from "../lib/approval-steer";
import { installTypedApprovals, typedApprovalAttributes } from "../lib/typed-approvals";
import { resolveWhatsappInputAuth, verifyInteractiveWhatsapp, whatsappAuth, WhatsappLinkChanged } from "../lib/whatsapp-auth";
import { createBrazilFallback } from "../lib/whatsapp-brazil-fallback";
import { wrapWhatsappFetch } from "../lib/whatsapp-delivery-diagnostics";
import { isWhatsappMoveReply, whatsappIntake, whatsappSenderLocale } from "../lib/whatsapp-intake";
import { whatsappAst } from "../lib/whatsapp-links";

function interactiveDelivery(auth: MemberAuth["current"], threadId: string) {
  const authorize = (sender?: string) => verifyInteractiveWhatsapp(auth, threadId, sender);
  const post = async (message: string | PostableMarkdown) => {
    try {
      return await deliverWhatsapp(threadId, message, authorize);
    } catch (error) {
      if (!(error instanceof WhatsappLinkChanged)) throw error;
    }
  };
  return { post, authorize, userId: auth?.attributes.userId };
}

const lastMessageKey = (threadId: string) => `last-message:${threadId}`;
// Waka can write freely for 24 hours after someone's message.
const LAST_MESSAGE_TTL_MS = 24 * 60 * 60 * 1000;

const FIRST_QUESTION = { yes: "first-question:yes", no: "first-question:no" };

/** WhatsApp cuts a message with buttons at 1,024 characters. The question must show whole, so a longer one takes a typed answer. */
function offerMessage({ id, text, yes, no, hint }: FirstQuestionOffer) {
  const fallbackText = `${text}\n${hint}`;
  if (text.length > 1_024) return fallbackText;
  const buttons = [Button({ id: FIRST_QUESTION.yes, label: yes, value: id }), Button({ id: FIRST_QUESTION.no, label: no, value: id })];
  return { card: Card({ children: [CardText(text), Actions(buttons)] }), fallbackText };
}

function createBridge(settings: WhatsappSettings) {
  const state = createPostgresState({
    client: db.$client,
    autoCreateSchema: false,
    keyPrefix: whatsappKeyPrefix(settings.phoneNumberId),
  });
  const brazil = createBrazilFallback(state, settings);
  const whatsapp = createWhatsAppAdapter({ ...settings, fetch: wrapWhatsappFetch(fetchFinalReply, brazil) });
  // The adapter asks Chat SDK to copy every message to the database, also those of people who are not linked. It reads the
  // copy only to find the message that "typing…" and the read receipt belong to, so keep just that ID, of linked people.
  Object.assign(whatsapp, {
    persistThreadHistory: false,
    resolveTypingTargetMessageId: (threadId: string) => state.get<string>(lastMessageKey(threadId)),
  });
  const postMessage = whatsapp.postMessage.bind(whatsapp);
  whatsapp.postMessage = (threadId, message) => {
    if (typeof message !== "object" || !("markdown" in message)) return postMessage(threadId, message);
    const { markdown, ...rest } = message;
    return postMessage(threadId, { ...rest, ast: whatsappAst(markdown) });
  };
  // Eve handles unsupported edits by retiring approval cards and posting sign-in results as new messages.
  const editMessage = whatsapp.editMessage.bind(whatsapp);
  whatsapp.editMessage = async (...args) => {
    try {
      return await editMessage(...args);
    } catch (error) {
      if (error instanceof Error && error.message === "WhatsApp does not support editing messages. Use postMessage to send a new message instead.") {
        throw new NotImplementedError(error.message, "editMessage", error);
      }
      throw error;
    }
  };
  const scheduledDelivery = {
    state, phoneNumberId: settings.phoneNumberId, templateName: settings.scheduledTemplate,
    sendTemplate: whatsapp.sendTemplate.bind(whatsapp),
  };
  const bridge = chatSdkChannel({
    userName: "Waka",
    adapters: { whatsapp },
    state,
    // Deliver consecutive messages immediately so Eve can steer the running turn.
    concurrency: "concurrent",
    turnPolicy: "steer",
    // WhatsApp cannot edit a sent message: post the reply once when the turn completes.
    streaming: false,
    async resolveInputAuth(event) {
      const auth = await resolveWhatsappInputAuth(event);
      const choice = whatsappBudgetSelection(event.actionId, event.value) ?? whatsappAlwaysSelection(event.actionId, event.value);
      return auth && choice ? { ...auth, attributes: { ...auth.attributes, ...choice } } : auth;
    },
    events: {
      async "content.completed"({ data }, { channel, session }) {
        const thread = channel.thread;
        if (data.kind !== "text" || data.phase !== "reply" || typeof data.value !== "string" ||
            !data.value.trim() || data.interrupted || !thread) return;
        const text = data.value;
        const auth = session.auth.current;
        if (auth?.attributes.scheduledOccurrenceId) {
          const { eventRunId, scheduledSegmentId } = auth.attributes;
          if (typeof eventRunId === "string" && (typeof scheduledSegmentId !== "string" || !await eventRunLive(eventRunId, scheduledSegmentId))) return;
          await deliverScheduledWhatsapp(auth, thread.id, text, session.id + ":" + data.partId, scheduledDelivery);
        } else {
          const delivery = interactiveDelivery(auth, thread.id);
          await deliverFinalReply("whatsapp", () => delivery.post({ markdown: text }), delivery, agentActor(auth, session.id + ":" + data.partId));
        }
      },
      async "turn.settled"({ data }, { channel, session, view }) {
        clearTrackedInteractions(channel.state as ApprovalUxState);
        const auth = session.auth.current;
        if (auth?.attributes.eventRunId) return settleChatEventRun(auth.attributes, data.outcome === "completed", silentEvent(auth.attributes, view, data.turnId));
        if (data.outcome === "completed") {
          await recordAiReadiness(null).catch(() => console.warn("Could not clear AI Gateway readiness"));
          const notice = channel.thread && await lowCreditNotice(data, lowCreditScope(auth), { sessionId: session.id });
          if (notice) await deliverWhatsapp(channel.thread.id, { markdown: notice }).catch(() => console.warn("Could not send the low-credit notice"));
          return;
        }
        if (!channel.thread) return;
        const threadId = channel.thread.id;
        if (auth?.attributes.scheduledOccurrenceId) {
          await notifyWhatsappScheduledFailure(auth, threadId, data.error?.code ?? "eve_turn_cancelled",
            (text, authorize) => deliverWhatsapp(threadId, text, authorize), scheduledDelivery);
          return;
        }
        await giveBackContinuedRun({ session, view }, data.turnId, threadId);
        const notice = await creditNotice(data, memberScope({ current: auth }), { view, sessionId: session.id });
        const message = notice ? { markdown: notice } : await turnFailureNotice(data);
        if (message) await interactiveDelivery(auth, threadId).post(message);
      },
      async "session.ended"({ data }, { channel, session }) {
        clearTrackedInteractions(channel.state as ApprovalUxState);
        const auth = session.auth.current ?? session.auth.initiator;
        if (auth?.attributes.scheduledOccurrenceId || !channel.thread) return;
        const notice = await turnFailureNotice(data, true);
        if (notice) await interactiveDelivery(auth, channel.thread.id).post(notice);
      },
    },
  });

  async function send(thread: Thread, member: WhatsappMember, waUserId: string, content: Parameters<typeof applySkillCommand>[0],
    idempotencyKey: string, attributes: Record<string, string> = {}) {
    await bridge.send(await applySkillCommand(content, member.organizationId, "whatsapp"), {
      thread,
      idempotencyKey,
      auth: whatsappAuth({ ...member, orgId: member.organizationId }, { waUserId, threadId: thread.id, ...attributes }),
    });
  }

  /** True when a linked sender's message or button press was about the question they asked before linking. */
  async function answersFirstQuestion(thread: Thread, member: WhatsappMember, waUserId: string, answer: Parameters<typeof takeFirstQuestion>[3], key: string) {
    const saved = await takeFirstQuestion("whatsapp", waUserId, { member: async () => member, locale: whatsappSenderLocale(waUserId) }, answer);
    if (!saved) return false;
    if (saved === "early") return true;
    if ("reply" in saved) await thread.post(saved.reply);
    else await runFirstQuestion(saved, () => send(thread, member, waUserId, saved.run, key), (text) => thread.post(text));
    return true;
  }

  async function handle(thread: Thread, message: Message) {
    const waUserId = message.author.userId;
    const hasFiles = message.attachments.length > 0;
    const intake = await whatsappIntake({
      waUserId,
      text: message.text,
      displayNumber: settings.displayNumber,
    });
    const offer = intake.kind === "reply" ? intake.offer : undefined;
    // An offer goes out first: it is already saved, and results that cannot be delivered must not hold it back.
    if (intake.kind === "reply" && offer) await postLinkReply("whatsapp", intake.welcome, () => thread.post(offerMessage(offer)), offer);
    const member = intake.kind === "turn" ? intake.member
      : intake.kind === "reply" && (intake.reason === "linked" || intake.reason === "link_invalid")
        ? await whatsappLinkedMemberOf(waUserId) : null;
    if (member) await state.set(lastMessageKey(thread.id), message.id, LAST_MESSAGE_TTL_MS).catch(() => console.warn("Could not save which WhatsApp message to mark as read"));
    if (member && whatsappSenderAiChatAvailable(waUserId, { organizationId: member.organizationId })) {
      await deliverPendingScheduledResults(member, waUserId, thread.id,
        (text) => deliverFinalReply("whatsapp", () => deliverWhatsapp(thread.id, { markdown: text }), undefined, undefined, "scheduled"), state);
    }
    if ((!message.text.trim() && !hasFiles) || intake.kind === "ignore" || offer) return;
    if (intake.kind === "reply") {
      if (intake.reason === "not_linked" && !isWhatsappMoveReply(message.text)) await keepFirstQuestion("whatsapp", waUserId, message.text, hasFiles);
      await postLinkReply("whatsapp", intake.welcome, () => thread.post(intake.text));
      return;
    }
    const { member: linkedMember } = intake;
    const answer = { text: message.text, hasFiles, sentAt: message.metadata.dateSent.getTime() };
    if (await answersFirstQuestion(thread, linkedMember, waUserId, answer, message.id)) return;
    const attributes = await typedApprovalAttributes(state, {
      threadId: thread.id, memberId: linkedMember.memberId, text: message.text, hasAttachments: hasFiles,
    });
    await send(thread, linkedMember, waUserId, messageContentOf(message), message.id, attributes);
  }

  bridge.bot.onAction(Object.values(FIRST_QUESTION), async (event) => {
    const { orgId, userId, memberId } = (await resolveWhatsappInputAuth(event))?.attributes ?? {};
    const thread = event.thread as Thread | null;
    if (!thread || !event.value || !orgId || !userId || !memberId) return;
    await answersFirstQuestion(thread, { organizationId: orgId, userId, memberId }, event.user.userId,
      { offerId: event.value, yes: event.actionId === FIRST_QUESTION.yes }, "first-question:" + event.value);
  });

  bridge.bot.onNewMention(async (thread, message) => {
    await thread.subscribe();
    await handle(thread, message);
  });
  bridge.bot.onSubscribedMessage(handle);

  installPlainSignIns(compiledAdapter(bridge.channel), "whatsapp", (auth, threadId, text) => interactiveDelivery(auth, threadId).post(text));
  installTypedApprovals({
    adapter: compiledAdapter(bridge.channel),
    state,
    label: "WhatsApp",
    renderPrompt: (localized) => localized.buttons.length ? {
      card: Card({ children: [CardText(localized.prompt), Actions(localized.buttons.map(button => {
        // WhatsApp limits reply button titles to 20 characters. The full offer stays in the card body.
        const short = { "Always approve this tool": "Always approve", "Sempre aprovar esta ferramenta": "Sempre aprovar", "Dieses Tool immer genehmigen": "Immer genehmigen" };
        return Button({ ...button, label: Object.hasOwn(short, button.label) ? short[button.label as keyof typeof short] : button.label });
      }))] }),
      fallbackText: localized.fallbackText,
    } : localized.fallbackText,
  });

  return { ...bridge, whatsapp, state, phoneNumberId: settings.phoneNumberId, scheduledDelivery, brazil };
}

let current: { key: string; bridge: ReturnType<typeof createBridge> } | undefined;

export async function configuredWhatsapp() {
  const settings = readWhatsappSettings();
  if (!settings) return null;
  const key = JSON.stringify(settings);
  if (current?.key !== key) current = { key, bridge: createBridge(settings) };
  const { bridge } = current;
  await bridge.bot.initialize();
  return bridge;
}

export async function deliverScheduledWhatsapp(
  auth: { authenticator: string; attributes: Record<string, unknown> }, threadId: string, text: string, key: string,
  delivery: Parameters<typeof recordScheduledReply>[4],
) {
  return recordScheduledReply(auth, threadId, text,
    (value, authorize, reply) => deliverFinalReply("whatsapp", () => deliverWhatsapp(threadId, { markdown: value }, authorize),
      undefined, reply ? agentActor(auth, key) : undefined, auth.attributes.eventRunId ? "rate-limit" : "scheduled"),
    delivery);
}

export async function deliverWhatsapp(
  threadId: string,
  message: string | PostableMarkdown,
  authorize?: (waUserId: string) => Promise<void>,
) {
  const active = await configuredWhatsapp();
  if (!active) throw new Error("whatsapp_not_paired");
  const { phoneNumberId, userWaId } = active.whatsapp.decodeThreadId(threadId);
  if (phoneNumberId !== active.phoneNumberId) throw new Error("whatsapp_not_paired");
  await authorize?.(userWaId);
  const thread = new ThreadImpl({
    adapter: active.whatsapp,
    channelId: threadId,
    id: threadId,
    isDM: true,
    stateAdapter: active.state,
  });
  const sent = await thread.post(message);
  return { messageId: sent.id, state: active.state };
}

export async function deliverWhatsappFile(threadId: string, file: FileUpload, identity: SessionIdentity, signal: AbortSignal) {
  await deliverWhatsapp(threadId, { files: [file], markdown: "" }, async (waUserId) => {
    const binding = await whatsappMemberOf(waUserId);
    if (!binding || binding.memberId !== identity.memberId || binding.organizationId !== identity.orgId || binding.userId !== identity.userId) {
      throw new Error("The WhatsApp account is no longer linked to this workspace.");
    }
    signal.throwIfAborted();
  });
}

// Eve compiles the Chat SDK event shape synchronously. The real adapter, its credentials and
// its phone-specific state are created only when a route or a delivery needs them.
type WhatsappChannel = ReturnType<typeof createBridge>["channel"];
type ChannelState = WhatsappChannel["routes"][number] extends import("eve/channels").RouteDefinition<infer State> ? State : never;
const template = chatSdkChannel({
  userName: "Waka",
  adapters: {},
  state: createPostgresState({ client: db.$client, autoCreateSchema: false }),
  turnPolicy: "steer",
}).channel;

function compiledAdapter(channel: WhatsappChannel): Record<string, unknown> {
  return (channel as WhatsappChannel & { adapter: Record<string, unknown> }).adapter;
}

async function handleWebhook(request: Request, args: RouteHandlerArgs<ChannelState>) {
  const received = Date.now();
  const active = await configuredWhatsapp();
  const route = active?.channel.routes.find((candidate) => candidate.method === request.method);
  if (!active || !route || route.transport === "websocket") return new Response("WhatsApp is not configured", { status: 503 });
  const webhook = request.method === "POST" ? request.clone() : null;
  try {
    const response = await route.handler(request, {
      ...args,
      from(threadId) {
        const memberAddress = (memberId: unknown) => {
          if (typeof memberId !== "string" || !memberId) throw new Error("WhatsApp session requires a linked member.");
          return JSON.stringify([threadId, memberId]);
        };
        return {
          ...args.from(threadId),
          async send(message, options) {
            const { answer, turnPolicy } = await privateChatInput(options.auth, extractPlainMessageText(message));
            if (answer) return answer;
            const address = memberAddress(options.auth?.attributes.memberId);
            const incoming = options.state?.thread?.currentMessage;
            const sentAt = Date.parse(incoming?.metadata.dateSent ?? "");
            const send = (chosen: typeof options) => args.from(address).send(message, { ...chosen, turnPolicy, state: { ...chosen.state, ...messageTime(received, sentAt) } });
            // A message that releases a held notice was sent before it, so it is no reply to it.
            return incoming ? sendReply(options, {
              channel: "whatsapp", thread: threadId, messageId: incoming.id, shared: false, sentAt,
            }, async () => answer === null || privateChatBusy(options.auth, () => args.resolveSession(address)), send) : send(options);
          },
          async respond(answers, options) {
            const [answer] = answers as readonly { interactionId: string; optionId?: string }[];
            if (answer?.interactionId.startsWith("run-")) {
              const { orgId, memberId, userId } = options.auth?.attributes ?? {};
              if (typeof orgId === "string" && typeof userId === "string" && typeof memberId === "string") {
                const receipt = await answerScheduledBudget(answer.interactionId, answer.optionId ?? "", { channel: "waka-whatsapp", orgId, userId, memberId });
                if (receipt) return receipt;
              }
              throw new Error("Inactive scheduled continuation");
            }
            return args.from(memberAddress(options.auth?.attributes.memberId)).respond(answers, options);
          },
        };
      },
    });
    // Only process delivery statuses after Chat SDK verifies the signed payload.
    if (webhook && response.ok) await recordWindowClosedStatuses(await webhook.json(), active.scheduledDelivery, active.brazil);
    return response;
  } finally {
    if (webhook && !webhook.bodyUsed) await webhook.body?.cancel();
  }
}

function runtimeAdapter() {
  const adapter = Object.fromEntries(Object.entries(compiledAdapter(template)).map(([name, value]) => {
    if (typeof value !== "function") return [name, value];
    // Eve calls this synchronously, before awaiting delivery and event handlers.
    if (name === "createAdapterContext") return [name, (context: unknown) => context];
    return [name, async (payload: unknown, context?: object) => {
      const active = await configuredWhatsapp();
      if (!active) throw new Error("WhatsApp is not configured");
      const adapter = compiledAdapter(active.channel);
      const handler = adapter[name];
      if (typeof handler !== "function") return;
      if (!context || name === "fetchFile" || typeof adapter.createAdapterContext !== "function") {
        return handler(payload, context);
      }
      // Rebuild the thread with the current adapter and retain Eve's event metadata.
      return handler(payload, { ...context, ...adapter.createAdapterContext(context) });
    }];
  }));
  return { ...adapter, preserveAuthAttributes: [CONTINUED_RUN] };
}

export const channel: WhatsappChannel = {
  ...template,
  routes: [GET("/eve/v1/whatsapp", withWebhookEvent("whatsapp", handleWebhook)), POST("/eve/v1/whatsapp", withWebhookEvent("whatsapp", handleWebhook))],
  async receive(input, context) {
    const active = await configuredWhatsapp();
    if (!active) throw new Error("whatsapp_not_paired");
    const occurrence = input.auth?.attributes.scheduledOccurrenceId;
    if (typeof occurrence !== "string") return active.channel.receive!(input, context);
    // Conversation-mode scheduled turns share the member's WhatsApp session; task-mode runs (every team run) stay isolated.
    return active.channel.receive!(input, {
      ...context,
      from: (threadId) => context.from(scheduledSessionAddress("whatsapp", threadId, input.auth)),
    });
  },
  ...{ adapter: runtimeAdapter() },
};

export default channel;
