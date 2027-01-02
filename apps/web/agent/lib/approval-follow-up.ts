import { parseWebThreadId } from "@waka/db";
import { batchRows } from "@waka/protocol/batch-selection";
import type { ApprovalContext } from "eve";
import { defineState } from "eve/context";
import { deliveries, interactions, openInteractions } from "eve/events";
import { defineHarness } from "eve/experimental/harness";

import { hasApprovalJudge, judgeApproval } from "./approval-intent";
import { messageText } from "./message-text";
import { MEMBER_AUTHENTICATORS } from "./whatsapp-auth";
import type { MemberAuth } from "./tool-support";

type FollowUp = {
  turn: string;
  card: string;
  owner: string;
  tool: string;
  action?: string;
  delivery?: string;
  available: boolean;
  intent: "ask" | "approve" | "stop";
  forced?: string[];
  handled?: boolean;
};
const pending = defineState<FollowUp | null>("waka.approval.followUp", () => null);

function identity(auth: MemberAuth) {
  const a = auth.current, attrs = a?.attributes;
  if (!a || !MEMBER_AUTHENTICATORS.some(name => name === a.authenticator) || a.issuer?.startsWith("scheduled:") || a.principalType !== "user" || !attrs?.orgId || !attrs.memberId || attrs.userId !== a.principalId ||
      attrs.scheduledOccurrenceId || attrs.eventRunId || attrs.scheduledSegmentId || attrs.slackFollow || attrs.teamsFollow ||
      attrs.webIntroduction || attrs.continuesRun) return;
  return JSON.stringify([a.authenticator, a.issuer, attrs.orgId, attrs.memberId, a.principalId]);
}

function actionId(input: unknown) {
  return input && typeof input === "object" && "actionId" in input && typeof input.actionId === "string" ? input.actionId : undefined;
}

/** Keep the normal review and target pin even if the tool would now run automatically. */
export function reviewAgain(turn: string | undefined, tool: string, input: unknown) {
  if (!turn) return false;
  let item;
  try { item = pending.get(); } catch { return false; }
  return !!item && (item.intent !== "approve" || !!item.handled) && item.turn === turn && item.tool === tool &&
    (!item.action || item.action === actionId(input));
}

export function followUpPolicy({ session, toolName, toolInput, callId }: ApprovalContext) {
  if (!reviewAgain(session.turn?.id, toolName, toolInput)) return;
  pending.update(item => item && { ...item, forced: [...new Set([...(item.forced ?? []), callId])] });
  return "user-approval" as const;
}

export function needsFreshReview(turn: string, callId: string) {
  const item = pending.get();
  return item?.turn === turn && item.forced?.includes(callId);
}

function changedSomething(tool: string, output: unknown) {
  if (output && typeof output === "object" && "operationType" in output) {
    return output.operationType === "write" || output.operationType === "destructive";
  }
  if (tool === "tasks") return !!output && typeof output === "object" && !("items" in output || "item" in output || "savedResults" in output || "error" in output);
  return /^(?:send_file|send_slack_dm|post_to_slack_channel|send_teams_dm|post_to_teams_room|answer_slack_dm|write_file|edit_file|publish_doc|send_email|schedule_task|update_scheduled_task|delete_doc)$/.test(tool);
}

const speaker = defineState<{ turn: string; owner?: string } | null>("waka.approval.speaker", () => null);

export function followUpHarness(judge = judgeApproval) {
  return defineHarness({
    async call(ctx, below) {
      // turnContext only sees the first step. Discovery may precede the request.
      if (ctx.purpose === "turn") pending.update(item => item && { ...item, available: Object.hasOwn(ctx.request.tools, item.tool) });
      return below();
    },
    async next(ctx, below) {
      const result = await below();
      const { session, turn, view } = ctx;
      const discussion = parseWebThreadId(session.auth.current?.attributes.webThreadId)?.taskId;
      if (!turn || session.parent || session.schedule || (!discussion && judge === judgeApproval && !hasApprovalJudge())) return result;
      const owner = identity(session.auth);
      const prior = speaker.get();
      if (prior?.turn !== turn.id) speaker.update(() => ({ turn: turn.id, owner }));
      else if (owner !== prior.owner) {
        speaker.update(() => ({ turn: turn.id }));
        pending.update(() => null);
        return result;
      }
      const cards = interactions(view).filter(card => card.turnId === turn?.id);
      const card = cards.at(-1), call = card?.call, options = card?.request.options;
      const latest = turn && deliveries(view, { turnId: turn.id }).at(-1);
      if (!owner || !call || !card || card.taskId ||
          card.outcome !== "withdrawn" || card.reason !== "superseded-by-message" ||
          card.request.kind !== "approval" || options?.length !== 2 ||
          options[0]?.id !== "approve" || options[1]?.id !== "deny" ||
          !card.request.prompt || batchRows(card.request.prompt) || openInteractions(view).length ||
          cards.some(c => c !== card && c.stepIndex === card.stepIndex) ||
          ["connector_execute_batch", "connector_update_tool_permissions", "aisa_set_budget"].includes(call.name) ||
          !call.input || typeof call.input !== "object" || "aisaBudgetUsd" in call.input ||
          (call.name === "integration_execute" && "items" in call.input) ||
          (call.name === "integration_manage" && "action" in call.input && call.input.action === "update_permissions") ||
          !latest || latest.reply || !latest.parts?.length) {
        pending.update(() => null);
        return result;
      }
      // A follow-up to a harness call enters through "call", without another turnContext.
      const previous = pending.get();
      if (previous?.card !== card.interactionId && (prior?.turn !== turn.id || prior.owner !== owner ||
          (latest.principal && (latest.principal.type !== "user" || latest.principal.id !== session.auth.current?.principalId || latest.principal.issuer !== session.auth.current?.issuer)) ||
          (latest.source && (!("channel" in latest.source) || latest.source.hook || latest.source.scheduleId)))) return result;
      const words = messageText(latest.parts);
      const intent = previous?.card === card.interactionId ? previous.intent
        : !discussion && latest.parts.length === 1 && latest.parts[0]?.kind === "text" && words
          ? await judge(session, turn.id, card.interactionId, card.request.prompt, words) : "ask";
      pending.update(item => item?.card === card.interactionId
        ? { ...item, handled: item.handled || item.delivery !== latest.deliveryId }
        : { intent, card: card.interactionId, tool: call.name, action: actionId(call.input), turn: turn.id, owner,
            delivery: latest.deliveryId, available: previous?.tool === call.name && previous.available });
      const item = pending.get();
      if (!item?.delivery || item.handled || item.turn !== ctx.turn?.id || item.owner !== identity(ctx.session.auth) ||
          ctx.reason !== "model" || result.settle === undefined || !ctx.lastStep?.text.trim() ||
          (await ctx.getTasks())?.working.length || openInteractions(ctx.view).length) return result;
      pending.update(current => current && { ...current, handled: true });

      const index = ctx.calls.findIndex(c => c.callId === card?.call?.callId);
      const original = ctx.calls[index];
      const later = ctx.calls.slice(index + 1);
      if (!original || original.status !== "denied" || !card?.request.prompt ||
          later.some(c => c.tool === item.tool && (!item.action || item.action === actionId(c.input)))) return result;
      if (!words || item.intent === "stop") return result;
      if (!item.available || !original.input || typeof original.input !== "object" ||
          later.some(c => c.status === "completed" && changedSomething(c.tool, c.output))) {
        const channel = ctx.session.auth.current?.authenticator;
        if (channel === "waka-whatsapp" || channel === "waka-imessage") {
          return { model: { message: "Tell the requester briefly in their language that the previous approval expired without execution. Do not call tools." } };
        }
        return result;
      }
      return { call: [{ tool: original.tool, input: original.input, tag: "approval-follow-up" }] };
    },
  });
}

export const approvalFollowUp = followUpHarness();
