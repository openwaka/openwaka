import { defineState } from "eve/context";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { sameMemberResponder } from "../lib/approval-ux";
import { automatedTurn, internalSlackMember, turnChatAudience } from "../lib/chat-audience";
import { checkOwnTool, withReason } from "../lib/connector-judge";
import type { ReviewReason } from "../lib/connector-approval-copy";
import { prepareSlackDm, sendSlackDm, slackDmCall, slackDmPrompt, type SlackDm } from "../lib/slack-dm";
import { parseToolInput } from "../lib/tool-support";

const person = z.string().trim().min(1).max(120);
const inputSchema = z.object({
  recipient: z.union([person, z.array(person).min(1).max(7)]).describe("Slack mention, user ID, name, handle or email. Use an array for one group DM. The requester is added automatically."),
  text: z.string().trim().min(1).max(36_000).describe("The Markdown message to send."),
  expectsAnswer: z.boolean().default(true).describe("False when the message only informs and needs no answer."),
}).strict();

// Never resolve a name again after the request was reviewed.
const drafts = defineState<{ turnId: string; calls: Record<string, SlackDm & { attempted?: boolean; reason?: ReviewReason }> }>(
  "waka.slack.dmDrafts", () => ({ turnId: "", calls: {} }),
);

function repeated(turnId: string, dm: SlackDm) {
  const state = drafts.get();
  return state.turnId === turnId && Object.values(state.calls).some(previous => previous.attempted &&
    previous.body === dm.body && previous.recipients.length === dm.recipients.length &&
    previous.recipients.every(person => dm.recipients.some(other => other.id === person.id)));
}

const duplicate = "This DM was already attempted this turn. Check Slack instead of sending it again.";

const send = defineTool({
  availableInSubagents: false,
  description: "Only when the user explicitly asks to send a Slack DM to a teammate, themselves or a group of 2–7 full members including the requester. " +
    "If a DM reply answers a teammate’s question that a background note here lists, use answer_slack_dm instead. " +
    "If it is meant for a teammate whose relayed message is not listed there, offer to send the answer back with send_slack_dm for the replying user to approve. " +
    "When it needs approval, the requester sees a card by itself, so never ask for approval in text. Ask them to clarify ambiguous names. If the result has `waiting`, reply with only " +
    "\"Messaged <recipient>, waiting for a reply.\" in this conversation's language. Otherwise confirm briefly here " +
    "without repeating the message. Never print bare Slack user IDs.",
  inputSchema,
  approval: {
    async request({ toolInput, session, callId, abortSignal }) {
      const turnId = session.turn.id;
      const state = drafts.get();
      const pinned = state.turnId === turnId ? state.calls[callId] : undefined;
      try {
        const draft = await prepareSlackDm(session.auth, parseToolInput(inputSchema, toolInput), pinned);
        if (repeated(turnId, draft)) return { type: "denied", reason: duplicate };
        const check = await checkOwnTool({ session, callId, abortSignal }, slackDmCall(draft));
        const reviewed = check === "approved" ? draft : { ...draft, reason: check.reason };
        drafts.update(previous => ({
          turnId, calls: { ...(previous.turnId === turnId && previous.calls), [callId]: reviewed },
        }));
        return check === "approved" ? check : "user-approval";
      } catch (error) {
        return { type: "denied", reason: (error as Error).message };
      }
    },
    response: sameMemberResponder,
    prompt({ callId }) {
      const draft = drafts.get().calls[callId];
      if (!draft) throw new Error("Slack DM approval details are unavailable.");
      return withReason(slackDmPrompt(draft), draft.reason, draft.locale);
    },
  },
  async execute(input, ctx) {
    const state = drafts.get();
    const draft = state.calls[ctx.callId];
    if (!draft || state.turnId !== ctx.session.turn.id) throw new Error("Request a new Slack DM approval.");
    if (!ctx.approval && await checkOwnTool(ctx, slackDmCall(draft)) !== "approved") throw new Error("Sending a Slack DM requires the requester's approval.");
    if (repeated(state.turnId, draft)) throw new Error(duplicate);
    const result = await sendSlackDm(ctx.session.auth, parseToolInput(inputSchema, input), draft, ctx.abortSignal, ctx.session.id + ":" + ctx.callId);
    drafts.update(previous => ({ ...previous, calls: { ...previous.calls, [ctx.callId]: { ...draft, attempted: true } } }));
    return result;
  },
});

export default defineDynamic(async ctx => {
  const auth = ctx.session.auth;
  if (auth.current?.authenticator !== "waka-slack" || automatedTurn(auth) || auth.current.attributes.eventRunId) return null;
  return internalSlackMember(auth, await turnChatAudience(ctx)) ? { send_slack_dm: send } : null;
});
