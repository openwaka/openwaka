import { defineDynamic, defineWorkflowTool, type WorkflowStepToolContext, type WorkflowToolContext } from "eve/tools";
import { z } from "zod";

import { automatedTurn, internalSlackMember, turnChatAudience } from "../lib/chat-audience";
import { deliverRelayAnswer, prepareRelayAnswer } from "../lib/slack-relay";
import type { RelayOption } from "../lib/slack-relay-card";

async function prepare(relay: string, answer: string, ctx: WorkflowStepToolContext) {
  "use step";
  return prepareRelayAnswer(ctx.session.auth, relay, answer);
}

/** Ignores `ctx.abortSignal`: a new message must not stop a delivery that the press already decided. */
async function deliver(relay: string, answer: string, option: RelayOption, ctx: WorkflowStepToolContext) {
  "use step";
  return deliverRelayAnswer(ctx.session.auth, relay, answer, option, `${ctx.session.id}:${ctx.callId}`);
}

/** One press is the whole approval: the card holds the exact message. */
async function answerQuestion({ relay, answer }: { relay: string; answer: string }, ctx: WorkflowToolContext) {
  "use workflow";
  const card = await prepare(relay, answer, ctx);
  if ("status" in card) return card;
  const choice = await ctx.ask({ ...card, display: "confirmation" });
  const option = choice.status === "answered" && choice.optionId;
  if (option !== "post_in_thread" && option !== "tell_privately") return { status: "not_sent", next: "Nothing was sent." };
  return await deliver(relay, answer, option, ctx);
}

const tool = defineWorkflowTool({
  availableInSubagents: false,
  description: "Send the user's answer back to the teammate who asked them a question through Waka. Use it only for a question that a background note here lists. "
    + "The user sees the exact message and chooses between the original thread and a private message, so do not ask first. Follow `next` in the result.",
  inputSchema: z.object({
    relay: z.uuid().describe("The question's ID from the background note."),
    answer: z.string().trim().min(1).max(2_000).describe("The user's own words. Add nothing they did not say."),
  }).strict(),
  execute: answerQuestion,
});

// Offered in every internal DM, not only while a question is open: the tool list must not change within a conversation.
export default defineDynamic(async ctx => {
  const auth = ctx.session.auth;
  if (auth.current?.authenticator !== "waka-slack" || automatedTurn(auth) || auth.current.attributes.eventRunId) return null;
  const room = await turnChatAudience(ctx);
  return room.audience === "direct" && internalSlackMember(auth, room) ? tool : null;
});
