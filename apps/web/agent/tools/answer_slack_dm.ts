import { defineDynamic, defineWorkflowTool, type WorkflowStepToolContext, type WorkflowToolContext } from "eve/tools";
import { z } from "zod";

import { automatedTurn, internalSlackMember, turnChatAudience } from "../lib/chat-audience";
import { checkOwnTool } from "../lib/connector-judge";
import { deliverRelayAnswer, prepareRelayAnswer } from "../lib/slack-relay";
import type { RelayOption } from "../lib/slack-relay-card";

async function prepare({ relay, answer, sendTo }: Input, ctx: WorkflowStepToolContext) {
  "use step";
  return prepareRelayAnswer(ctx.session.auth, relay, answer, sendTo, call => checkOwnTool(ctx, call));
}

/** Ignores `ctx.abortSignal`: a new message must not stop a delivery that the press already decided. */
async function deliver(relay: string, answer: string, option: RelayOption, ctx: WorkflowStepToolContext) {
  "use step";
  return deliverRelayAnswer(ctx.session.auth, relay, answer, option, `${ctx.session.id}:${ctx.callId}`);
}

/** One press is the whole approval: the card holds the exact message. What the user asked to pass on goes out without it. */
async function answerQuestion(input: Input, ctx: WorkflowToolContext) {
  "use workflow";
  const { relay, answer } = input;
  const card = await prepare(input, ctx);
  if ("sendTo" in card) return await deliver(relay, answer, card.sendTo, ctx);
  if ("status" in card) return card;
  const choice = await ctx.ask({ ...card, display: "confirmation" });
  const option = choice.status === "answered" && choice.optionId;
  if (option !== "post_in_thread" && option !== "tell_privately") return { status: "not_sent", next: "Nothing was sent." };
  return await deliver(relay, answer, option, ctx);
}

const inputSchema = z.object({
  relay: z.uuid().describe("The question's ID from the background note."),
  answer: z.string().trim().min(1).max(2_000).describe("The user's own words. Add nothing they did not say."),
  sendTo: z.enum(["post_in_thread", "tell_privately"]).optional()
    .describe("Only when the user asked you to pass the answer on: post_in_thread if they named the thread or channel, otherwise tell_privately. Leave it out when they only answered."),
}).strict();
type Input = z.output<typeof inputSchema>;

const tool = defineWorkflowTool({
  availableInSubagents: false,
  description: "Send the user's answer back to the teammate who asked them a question through Setall. Use it only for a question that a background note here lists. "
    + "When it needs approval, the user sees the exact message and chooses between the original thread and a private message, so do not ask first. Follow `next` in the result.",
  inputSchema,
  execute: answerQuestion,
});

// Offered in every internal DM, not only while a question is open: the tool list must not change within a conversation.
export default defineDynamic(async ctx => {
  const auth = ctx.session.auth;
  if (auth.current?.authenticator !== "waka-slack" || automatedTurn(auth) || auth.current.attributes.eventRunId) return null;
  const room = await turnChatAudience(ctx);
  return room.audience === "direct" && internalSlackMember(auth, room) ? tool : null;
});
