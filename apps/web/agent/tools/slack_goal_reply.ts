import { db, tables } from "@waka/db";
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { deliverFinalReply } from "../lib/final-reply";
import { isGoalWake } from "../lib/goal-auth";
import { goalActor } from "../lib/goals";
import { agentActor } from "../lib/product-events";
import { claimReview, reviewedApproval } from "../lib/reviewed-change";
import { verificationApi, verificationDeadline } from "../lib/slack-channel-meta";
import { resolveJoinedChannel, slackActor, slackPostPrompt } from "../lib/slack-post";
import { claimSlackGoalReply } from "../lib/slack-thread-cache";
import { requestSlack } from "../lib/slack-webhook";
import { parseToolInput, record, requireMember, type MemberAuth } from "../lib/tool-support";

const inputSchema = z.object({ text: z.string().trim().min(1).max(1400) }).strict();
const timestamp = z.string().regex(/^\d+\.\d+$/);
const source = z.object({
  goalSlackRunId: z.string(), goalSlackTeam: z.string(), goalSlackChannel: z.string().regex(/^[CG][A-Z0-9]+$/),
  goalSlackTs: timestamp, goalSlackThread: timestamp, scheduledTurnId: z.string(), goalId: z.string(),
});

function origin(auth: MemberAuth) {
  const current = auth.current;
  if (!current || !isGoalWake(current) || current.attributes.webIntroduction || current.attributes.scheduledTrigger !== "manual") return;
  return source.safeParse(current.attributes).data;
}

async function plan(auth: MemberAuth, input: unknown, signal: AbortSignal) {
  const event = origin(auth);
  const actor = event && await goalActor(auth);
  if (!event || !actor || actor.wakeId !== event.goalId) throw new Error("Only a Slack message can start this kind of goal check.");
  await requireMember(auth);
  const { goalSlackRunId, goalSlackTeam, goalSlackChannel: channel, goalSlackTs: ts, goalSlackThread: threadTs, goalId } = event;
  const { organizationId, memberId, userId } = actor;
  // The handler finishes when the check queues. Its turn still identifies the exact watch that admitted it.
  const { eventHandlerRun: run, eventHandler: handler, eventSource: watch, reminder: goal } = tables;
  const [live] = await db.select({ types: watch.slackEventTypes }).from(run)
    .innerJoin(handler, eq(handler.id, run.handlerId)).innerJoin(watch, eq(watch.id, run.sourceId))
    .innerJoin(goal, eq(goal.id, handler.reminderId))
    .where(and(eq(run.id, goalSlackRunId), eq(run.organizationId, organizationId), eq(run.turnMessageId, event.scheduledTurnId),
      inArray(run.status, ["running", "completed"]), eq(handler.reminderId, goalId),
      // Marking complete pauses the watch for new events. Only this already admitted goal check can still reply.
      or(eq(handler.status, "active"), and(eq(goal.status, "paused"), sql`${goal.board} ->> 'finishCurrentCheck' = 'true'`, lt(handler.consecutiveFailures, 3))),
      eq(handler.createdByUserId, userId), eq(watch.kind, "slack_channel"), eq(watch.status, "active"),
      eq(watch.ownerMemberId, memberId), eq(watch.slackTeamId, goalSlackTeam), eq(watch.slackChannelId, channel)));
  if (!live?.types?.includes("message")) throw new Error("This Slack watch is no longer available for this goal.");
  const { connection, slackUserId, memberId: linked } = await slackActor(actor, signal);
  if (linked !== memberId || connection.slackTeamId !== goalSlackTeam || (actor.teamId && actor.teamId !== goalSlackTeam)) {
    throw new Error("The Slack workspace or goal creator changed.");
  }
  const target = await resolveJoinedChannel(connection, slackUserId, channel, { action: "post", scheduled: true, requireMembership: true }, signal);
  if (!target.ok) {
    if (target.error === "channel_archived") throw new Error("The watched Slack channel is archived. Nothing was posted.");
    if (target.error === "not_in_channel") throw new Error("The goal creator and Setall must both be in the watched Slack channel.");
    throw new Error(target.message);
  }
  const { text } = parseToolInput(inputSchema, input);
  // Only the server's tag is Slack markup. Never run the body through the name or Markdown converters.
  const body = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/@(?=channel\b|here\b|everyone\b)/gi, "＠");
  const reply = `<@${slackUserId}> ${body}`;
  return { actor, target, goalId, channel, ts, threadTs, reply, pin: JSON.stringify([goalSlackRunId, connection.id, channel, ts, threadTs, reply]) };
}

const replyTool = defineTool({
  availableInSubagents: false,
  description: "When the approved goal calls for it, reply once in the Slack thread that triggered this check. Supply plain text only. Setall mentions just the goal creator. You know only that a new message arrived, not what it says, so never describe or guess its content.",
  inputSchema,
  approval: reviewedApproval("goal-slack-reply-target", async (raw, { session, abortSignal }) => {
    const { actor, target, pin, channel, reply, threadTs } = await plan(session.auth, raw, abortSignal);
    if (!target.review) return null;
    const prompt = await slackPostPrompt({ ...actor, orgId: actor.organizationId }, target, `<#${channel}>`, reply, threadTs);
    return { actor, pin, prompt };
  }),
  async execute(input, ctx) {
    const auth = ctx.session.auth;
    const { actor, target, goalId, channel, ts, threadTs, reply, pin } = await plan(auth, input, ctx.abortSignal);
    if (target.review && !ctx.approval) throw new Error("The goal creator must approve this reply before posting.");
    if (ctx.approval) (await claimReview("goal-slack-reply-target", actor, ctx))(pin);
    const { id, botToken } = target.connection;
    // A cached thread can still contain a deleted message. Check the exact child as well as its parent.
    const result = await callSlackApi({ botToken, operation: "conversations.replies", api: verificationApi(verificationDeadline(ctx.abortSignal)),
      body: { channel, ts: threadTs, oldest: ts, latest: ts, inclusive: true, limit: 2 } }).catch(() => null);
    const messages = result?.ok && Array.isArray(result.messages) ? result.messages.map(record) : [];
    if (!messages.some(m => m?.ts === ts && (m.thread_ts ?? m.ts) === threadTs) ||
        messages.some(m => m?.subtype === "tombstone" || m?.subtype === "message_deleted")) {
      throw new Error("The source Slack message was deleted or could not be verified. Nothing was posted.");
    }
    // The goal may have been paused while Slack was answering.
    await requireMember(auth);
    ctx.abortSignal.throwIfAborted();
    if (!await claimSlackGoalReply(id, channel, ts, goalId)) throw new Error("A reply was already attempted or Slack disconnected. Do not retry.");
    try {
      await deliverFinalReply("slack", async () => {
        const sent = await requestSlack({ botToken, signal: ctx.abortSignal }, "chat.postMessage", {
          channel, thread_ts: threadTs, text: reply, parse: "none", unfurl_links: false, unfurl_media: false,
        });
        if (!sent.ok || !sent.ts) throw new Error("slack_send_failed");
      }, undefined, agentActor(auth.current, ctx.session.id + ":" + ctx.callId), "scheduled");
      return { status: "posted" };
    } catch {
      return { status: "unknown", message: "Slack delivery could not be confirmed. Do not retry." };
    }
  },
});

export default defineDynamic(ctx => !ctx.session.parent && origin(ctx.session.auth) ? { reply_to_slack_goal_message: replyTool } : null);
