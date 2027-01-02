import { defineState } from "eve/context";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { sameMemberResponder } from "../lib/approval-ux";
import { hasWebSlackTools, turnChatAudience } from "../lib/chat-audience";
import { canPostToSlack, postToSlackChannel, reviewSlackPostHere, type SlackPostDraft } from "../lib/slack-post";
import { parseToolInput } from "../lib/tool-support";

const inputSchema = z.object({
  text: z.string().trim().min(1).max(36_000).describe("Markdown to post. Tag people with <@USER_ID>. Plain @Name does not notify them. If the ID is unknown, use the plain display name. Never guess an ID."),
  channel: z.string().trim().max(120).optional().describe("Joined channel by #name, name, C/G ID or <#C...|name>. Omit for this channel or when threadTs is a Slack link."),
  threadTs: z.string().trim().min(1).max(500).optional().describe("Thread root ts from read_slack_channel_history or a Slack message permalink, including a link to a reply. Omit for a new top-level post."),
}).strict();

// The channel and text the requester saw on the card. A name is never resolved again after that.
const drafts = defineState<{ turnId: string; calls: Record<string, SlackPostDraft> }>("waka.slack.postDrafts", () => ({ turnId: "", calls: {} }));

const post = defineTool({
  availableInSubagents: false,
  description: "Post a new message or reply to a specific thread in a joined Slack channel (when the user asks, or when a goal instruction calls for posting/replying in Slack). " +
    "In Slack, stay in the current thread for ordinary replies without calling this tool. From web chat or a web goal, specify channel (or pass a Slack message permalink in threadTs). For a targeted reply, set threadTs. Without a link or timestamp, use read_slack_channel_history in the destination channel first to find the root ts. " +
    "When posting an approved DM draft, replace intended @Name mentions with <@USER_ID> using IDs from Slack context, read_slack_channel_history or list_team_members. " +
    "Setall adds the sender's name for another channel or thread. Briefly confirm in the original conversation without repeating the body, and link the message when the result has a url. " +
    "A post that people outside the team could read shows the requester an approval card by itself, so never ask for approval in text. " +
    "For pending_review, tell the requester to approve the DM preview and never claim it was posted. Use #channel names or clickable <#C...> or <#G...> mentions, never bare IDs.",
  inputSchema,
  approval: {
    async request({ toolInput, session, callId }) {
      const turnId = session.turn.id;
      const draft = await reviewSlackPostHere(session.auth, parseToolInput(inputSchema, toolInput)).catch(() => null);
      if (!draft) return "not-applicable";
      drafts.update(previous => ({ turnId, calls: { ...(previous.turnId === turnId && previous.calls), [callId]: draft } }));
      return "user-approval";
    },
    response: sameMemberResponder,
    prompt({ callId }) {
      const draft = drafts.get().calls[callId];
      if (!draft) throw new Error("Slack post approval details are unavailable.");
      return draft.prompt;
    },
  },
  execute(input, ctx) {
    // Without an approved card, a post that needs a review still goes to the requester's DM first.
    const approved = ctx.approval ? drafts.get() : undefined;
    const draft = approved?.turnId === ctx.session.turn.id ? approved.calls[ctx.callId] : undefined;
    return postToSlackChannel(ctx.session.auth, input, ctx.abortSignal, ctx.session.id + ":" + ctx.callId, draft);
  },
});

export default defineDynamic(async ctx => {
  const auth = ctx.session.auth;
  const room = await turnChatAudience(ctx);
  if (auth.current?.authenticator === "waka-slack") {
    if (auth.current.attributes.scheduledOccurrenceId) return null;
    return canPostToSlack(auth, room) ? { post_to_slack_channel: post } : null;
  }
  return await hasWebSlackTools(auth, room) ? { post_to_slack_channel: post } : null;
});
