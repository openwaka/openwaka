import { defineDynamic, defineTool } from "eve/tools";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { automatedTurn, internalSlackMember, liveInternalSlackChat, turnChatAudience } from "../lib/chat-audience";
import { slackDeliveryTarget } from "../lib/slack-auth";
import { isExternalSlackTurn } from "../lib/slack-external-review";
import { formPost, slackFormInput } from "../lib/slack-form";
import { requestSlack } from "../lib/slack-webhook";
import { requireMember } from "../lib/tool-support";

const send = defineTool({
  description: "Post one short message with a button opening a Slack form in this thread. Use when three or more structured answers are needed at once, or several people should answer the same questions. For one question or a choice use ask_question. Write all text in the user's language. Make clear that everyone in the thread sees the answers. Never ask for passwords, keys or payment data. Use requester for a single response that continues the request immediately. With anyone the form stays open and you read answers when someone asks in the thread.",
  inputSchema: slackFormInput,
  endsTurn: true,
  async execute(input, ctx) {
    const { auth } = ctx.session;
    const attrs = auth.current?.attributes;
    const metadata = ctx.channel?.metadata;
    const target = slackDeliveryTarget(attrs, metadata ?? {});
    const identity = await requireMember(auth);
    const chat = await liveInternalSlackChat(auth);
    if (!chat || !target?.threadTs || !identity.memberId || ctx.session.parent || automatedTurn(auth) || attrs?.eventRunId ||
        chat.channelId !== target.channelId || (metadata?.teamId && metadata.teamId !== chat.teamId) ||
        (metadata?.installationTeamId && metadata.installationTeamId !== chat.teamId) ||
        await isExternalSlackTurn(chat.orgId, ctx.session.id, ctx.session.turn.id)) {
      throw new Error("A verified internal Slack conversation is required.");
    }
    const { channelId, connection, slackUserId } = chat;
    const post = formPost({ ...input, connectionId: connection.id, channelId, threadTs: target.threadTs,
      requester: slackUserId, memberId: identity.memberId });
    // requestSlack records the outbound message and Waka's thread activity on confirmed delivery.
    const result = await requestSlack({ botToken: connection.botToken, signal: ctx.abortSignal }, "chat.postMessage",
      { channel: channelId, thread_ts: target.threadTs, ...post });
    if (!result.ok || typeof result.ts !== "string") throw new Error("Slack did not confirm the form. Do not resend automatically.");
    captureProductEvent("waka_slack_form_posted", { ...identity, source: "slack", key: channelId + ":" + result.ts },
      { kind: "form", respondents: input.respondents });
    return { sent: true };
  },
});

export default defineDynamic(async ctx => {
  const { auth, parent } = ctx.session;
  if (parent || auth.current?.authenticator !== "waka-slack" || automatedTurn(auth) || auth.current.attributes.eventRunId) return null;
  return internalSlackMember(auth, await turnChatAudience(ctx)) ? { send_slack_form: send } : null;
});
