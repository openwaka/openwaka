import { createPostgresState } from "@chat-adapter/state-pg";
import type { ResendRawMessage } from "@resend/chat-sdk-adapter";
import { db } from "@waka/db";
import type { FileUpload, Message, Thread } from "chat";
import { POST } from "eve/channels";
import { chatSdkChannel } from "eve/channels/chat-sdk";

import { recordAiReadiness } from "../../lib/ai-readiness";
import { appBaseURL } from "../../lib/auth/origin";
import { emailChannelConfigured, readEmailChannelSettings } from "../../lib/email-channel-config";
import { withWebhookEvent } from "../../lib/event-log";
import { messageTime } from "../lib/approval-steer";
import { clearTrackedInteractions, type ApprovalUxState } from "../lib/approval-ux";
import { creditNotice, lowCreditNotice, lowCreditScope } from "../lib/credit-notice";
import { confirmationPath, WakaEmailAdapter } from "../lib/email-adapter";
import { answerEmailApproval } from "../lib/email-approval-route";
import { claimEmailApproval, matchEmailApproval } from "../lib/email-approval";
import { currentEmailLink, emailAuth, hasVerifiedEmailMember, resolveEmailMember } from "../lib/email-auth";
import { extractTopReplyForApproval, formatInboundEmailPrompt, shouldSendUnknownSenderNotice } from "../lib/email-intake";
import { deliverFinalReply } from "../lib/final-reply";
import { installPlainSignIns } from "../lib/plain-sign-in";
import { agentActor } from "../lib/product-events";
import { memberScope } from "../lib/tool-support";
import { turnFailureNotice } from "../lib/turn-failure";
import { installTypedApprovals, typedApprovalAttributes } from "../lib/typed-approvals";

const settings = readEmailChannelSettings();
const state = createPostgresState({ client: db.$client, autoCreateSchema: false, keyPrefix: "openwaka:email" });
const resend = settings && new WakaEmailAdapter(settings, state);
const path = "/eve/v1/email";
const bridge = chatSdkChannel({
  userName: "Waka", adapters: resend ? { resend } : {}, state, routes: { resend: path },
  concurrency: "concurrent", turnPolicy: "steer", streaming: false,
  events: {
    async "content.completed"({ data }, { channel, session }) {
      const thread = channel.thread, auth = session.auth.current;
      if (data.kind !== "text" || data.phase !== "reply" || typeof data.value !== "string" || !data.value.trim() ||
          data.interrupted || !thread || thread.id !== auth?.attributes.emailThreadId || !await currentEmailLink(auth)) return;
      const markdown = data.value;
      await deliverFinalReply("email", () => thread.post({ markdown }), undefined, agentActor(auth, session.id + ":" + data.partId))
        .catch(() => undefined);
    },
    async "turn.settled"({ data }, { channel, session, view }) {
      clearTrackedInteractions(channel.state as ApprovalUxState);
      const thread = channel.thread, auth = session.auth.current;
      if (!thread || thread.id !== auth?.attributes.emailThreadId || !await currentEmailLink(auth)) return;
      if (data.outcome === "completed") {
        await recordAiReadiness(null).catch(() => console.warn("Could not clear AI readiness"));
        const scope = lowCreditScope(auth);
        const notice = scope && await lowCreditNotice(data, scope, { sessionId: session.id });
        if (notice) await thread.post({ markdown: notice });
        return;
      }
      const notice = await creditNotice(data, memberScope({ current: auth }), { view, sessionId: session.id }) ?? await turnFailureNotice(data);
      if (notice) await thread.post(notice);
    },
    async "session.ended"({ data }, { channel, session }) {
      clearTrackedInteractions(channel.state as ApprovalUxState);
      const thread = channel.thread, auth = session.auth.current ?? session.auth.initiator;
      if (!thread || thread.id !== auth?.attributes.emailThreadId || !await currentEmailLink(auth)) return;
      const notice = await turnFailureNotice(data, true);
      if (notice) await thread.post(notice);
    },
  },
});

async function receive(thread: Thread, message: Message) {
  if (message.author.isMe || !settings) return;
  const raw = message.raw as ResendRawMessage & { confirmedMemberId?: string };
  const member = await resolveEmailMember(raw.from);
  if (raw.confirmedMemberId && member?.memberId !== raw.confirmedMemberId) return;
  if (!member) {
    const base = appBaseURL();
    if (base && await shouldSendUnknownSenderNotice(raw.from)) {
      const disabled = await hasVerifiedEmailMember(raw.from);
      await thread.post(disabled
        ? "Email is not turned on for your team yet. Ask your team admin or check Chat apps in OpenWaka.\n" + new URL("/channels", base).href
        : "Please write from the verified email address on your OpenWaka account.\n" + new URL("/login", base).href);
    }
    return;
  }
  const top = extractTopReplyForApproval(message.text);
  const onlyImages = message.attachments.every(file => file.mimeType?.startsWith("image/"));
  const typed = onlyImages && await matchEmailApproval(member.memberId, thread.id, top, message.metadata.dateSent);
  // A second answer would otherwise become a new turn in Eve. Share the web claim until settlement or expiry.
  if (typed && !await claimEmailApproval(typed.token, typed.interactionId)) return;
  const text = typed ? top : formatInboundEmailPrompt({
    ...raw, body: message.text, ownAddresses: [settings.fromAddress, settings.inboundAddress],
  });
  const attributes = typed ? await typedApprovalAttributes(state, {
    threadId: thread.id, memberId: member.memberId, text, hasAttachments: false,
  }) : {};
  // The SDK serializes attachment references without their fetchData closures. Send the bounded bytes directly.
  const files = typed ? [] : await Promise.all(message.attachments.map(async file => ({
    type: "file" as const, filename: file.name, mediaType: file.mimeType ?? "application/octet-stream", data: await file.fetchData!(),
  })));
  await bridge.send(files.length ? [{ type: "text", text }, ...files] : text, {
    thread, idempotencyKey: message.id, auth: emailAuth(member, { emailThreadId: thread.id, ...attributes }),
  });
}

bridge.bot.onNewMention(receive);
bridge.bot.onSubscribedMessage(receive);
const adapter = (bridge.channel as typeof bridge.channel & { adapter: Record<string, unknown> }).adapter;
installPlainSignIns(adapter, "email", async (auth, threadId, text) =>
  threadId === auth?.attributes.emailThreadId && await currentEmailLink(auth) ? resend?.postMessage(threadId, text) : undefined);
installTypedApprovals({ adapter, state, label: "Email", renderPrompt: localized => localized.fallbackText });

export async function deliverEmailNotice(auth: Parameters<typeof currentEmailLink>[0], threadId: string, text: string) {
  if (!resend || threadId !== auth?.attributes.emailThreadId || !threadId.startsWith(`resend:${auth.attributes.emailSender}:`) ||
    !await currentEmailLink(auth)) throw new Error("There is no active email thread.");
  await bridge.bot.initialize();
  await resend.postMessage(threadId, text);
}

export async function deliverEmailFile(threadId: unknown, file: FileUpload, auth: Parameters<typeof currentEmailLink>[0], signal: AbortSignal) {
  if (!resend || typeof threadId !== "string" || threadId !== auth?.attributes.emailThreadId ||
      !threadId.startsWith(`resend:${auth.attributes.emailSender}:`) || auth.attributes.scheduledOccurrenceId ||
      !await currentEmailLink(auth)) throw new Error("There is no active email thread to send this file to.");
  signal.throwIfAborted();
  await bridge.bot.initialize();
  await resend.postMessage(threadId, { files: [file], markdown: file.filename });
}

const webhook = bridge.channel.routes.find(route => route.method === "POST");
const mailRoutes: typeof bridge.channel.routes = [path, confirmationPath].map(route => POST(route, withWebhookEvent("email", async (request, args) => {
  if (!emailChannelConfigured() || !webhook || webhook.transport === "websocket") return new Response("Email is not configured", { status: 503 });
  const received = Date.now();
  return webhook.handler(request, {
    ...args,
    from(threadId) {
      const address = (memberId: unknown) => {
        if (typeof memberId !== "string" || !memberId) throw new Error("Email session requires a member.");
        return JSON.stringify([threadId, memberId]);
      };
      return {
        ...args.from(threadId),
        send(message, options) {
          const sentAt = Date.parse(options.state?.thread?.currentMessage?.metadata.dateSent ?? "");
          return args.from(address(options.auth?.attributes.memberId)).send(message, {
            ...options, state: { ...options.state, ...messageTime(received, sentAt) },
          });
        },
        respond: (answers, options) => args.from(address(options.auth?.attributes.memberId)).respond(answers, options),
      };
    },
  });
})));

export const channel: typeof bridge.channel = {
  ...bridge.channel,
  routes: [...mailRoutes, POST("/eve/v1/email/approvals", answerEmailApproval)],
};

export default channel;
