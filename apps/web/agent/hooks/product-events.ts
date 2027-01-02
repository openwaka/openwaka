import { underlyingName } from "../integrations/routing";
import { call, calls, deliveries, delivery, interaction, reply, turn } from "eve/events";
import { defineHook } from "eve/hooks";

import { postedToolReply } from "../lib/tool-reply";
import { analyticsConfig } from "../../lib/analytics/config";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { approvedBatchCount } from "../../lib/connector-approval-target";
import { batchRows } from "@waka/protocol/batch-selection";
import { agentActor, agentDimensions } from "../lib/product-events";
import { hasConsentSection } from "../lib/scheduled-consent-copy";
import { refusedApproval } from "../lib/tool-support";
import { hasScheduledCard } from "../lib/scheduled-budget";
import { scheduledDecision } from "../lib/turn-limits";
import { turnTiming } from "../lib/turn-timing";
import { stepDecision } from "../lib/step-answers";

// Interaction timing is optional when a decision reaches a different worker.
const openedAt = new Map<string, number>();
const enabled = () => !!analyticsConfig(process.env.POSTHOG_KEY, process.env.POSTHOG_HOST);

const approvalKind = (request: { kind: string; prompt: string }, tool: string | undefined) =>
  batchRows(request.prompt)?.rows.length ? "batch" : request.kind === "budget" || tool === "aisa_run" || tool === "aisa_set_budget" ? "budget" : tool === "goal" ? "goal"
    : (tool === "schedule_task" || tool === "update_scheduled_task" || tool === "tasks") && hasConsentSection(request.prompt) ? "task_actions" : "action";

/** A step that an ordinary scheduled run asks its creator about. No other approval opens in such a run. */
const isStep = (caller: Parameters<typeof hasScheduledCard>[0], request: { kind?: string }) => request.kind === "approval" && hasScheduledCard(caller, request);

export default defineHook({
  events: {
    "turn.settled"({ data }, ctx) {
      if (!enabled()) return;
      const caller = ctx.session.auth.current;
      const timing = turn(ctx.view, data.turnId);
      const at = timing?.endedAt ? new Date(timing.endedAt) : undefined;
      const duration = at && timing?.startedAt ? at.getTime() - Date.parse(timing.startedAt) : undefined;
      const content = reply(ctx.view, data.turnId).filter(part => !part.interrupted);
      const kinds = content.filter(part => part.kind !== "text" || part.valueRef ||
        (typeof part.value === "string" && part.value.trim())).map(part => part.kind);
      const observed = calls(ctx.view, { turnId: data.turnId });
      const silent = observed.some(c => c.name === "no_reply" && c.state === "completed");
      const kind = kinds.includes("text") || postedToolReply(ctx.view, data.turnId) ? "text" : kinds.includes("file") ? "file" : kinds.includes("result") ? "result" : silent ? "no_reply" : "empty";
      const attrs = caller?.attributes;
      const cause = data.cause;
      const origin = cause && "deliveryId" in cause ? delivery(ctx.view, cause.deliveryId)?.source : undefined;
      const stopReason = data.outcome !== "cancelled" ? undefined :
        origin && "control" in origin && origin.control === "cancel" ? "stop_control" :
        cause && "hook" in cause ? "hook" : "other";
      const hasAttachment = deliveries(ctx.view, { turnId: data.turnId }).some(d => d.parts?.some(p => p.kind === "file"));
      captureProductEvent("waka_turn_finished", agentActor(caller, ctx.session.id + ":" + data.turnId, at), {
        ...agentDimensions(caller), outcome: data.outcome, reply_kind: kind, duration_ms: duration,
        ...turnTiming(ctx.view, data.turnId),
        cancel_reason: stopReason, has_attachment: hasAttachment,
        tool_count: observed.filter(c => c.kind === "tool").length,
        has_problem: attrs?.scheduledOccurrenceId ? observed.some(c => c.name === "report_problem" && c.state === "completed") : undefined,
        schedule_trigger: typeof attrs?.scheduledTrigger === "string" ? attrs.scheduledTrigger : undefined,
        schedule_kind: typeof attrs?.scheduledKind === "string" ? attrs.scheduledKind : undefined,
      });
    },
    "interaction.opened"({ data }, ctx) {
      if (!enabled()) return;
      if (data.request.kind !== "approval" && data.request.kind !== "budget") return;
      const caller = ctx.session.auth.current;
      const openedKey = ctx.session.id + ":" + data.interactionId;
      if (openedAt.size >= 1024) openedAt.delete(openedAt.keys().next().value!);
      openedAt.set(openedKey, ctx.now.getTime());
      const rows = batchRows(data.request.prompt)?.rows.length;
      const tool = "callId" in data.subject ? call(ctx.view, data.subject.callId)?.name : undefined;
      captureProductEvent("waka_approval_requested", agentActor(caller, ctx.session.id + ":" + data.interactionId, ctx.now), {
        ...agentDimensions(caller), approval_kind: isStep(caller, data.request) ? "task_step" : approvalKind(data.request, tool), batch_size: rows,
      });
    },
    async "interaction.settled"({ data }, ctx) {
      if (!enabled()) return;
      const caller = ctx.session.auth.current;
      const settled = interaction(ctx.view, data.interactionId);
      const request = settled?.request;
      if (request?.kind === "question" && data.outcome === "accepted") {
        captureProductEvent("waka_follow_up_received", agentActor(caller, ctx.session.id + ":" + data.interactionId, ctx.now), { ...agentDimensions(caller), kind: "question_answer" });
      }
      if (request?.kind !== "approval" && request?.kind !== "budget") return;
      const key = ctx.session.id + ":" + data.interactionId;
      // The persisted open time survives a decision that reaches another instance.
      const persisted = settled?.startedAt === undefined ? undefined : Date.parse(settled.startedAt);
      const opened = persisted !== undefined && !Number.isNaN(persisted) ? persisted : openedAt.get(key);
      openedAt.delete(key);
      const rows = batchRows(request.prompt)?.rows.length;
      // On an answer-only step Eve retains the original turn principal, without the responder's selection.
      const actor = agentActor(caller, key, ctx.now);
      const callId = settled?.call?.callId;
      const count = rows && data.outcome === "accepted" && callId && actor.orgId && actor.userId
        ? await approvedBatchCount(actor.orgId, actor.userId, ctx.session.id, callId, rows).catch(() => undefined)
        : undefined;
      const step = isStep(caller, request), text = data.response?.text;
      const choice = request.kind === "budget" && caller?.attributes.scheduledOccurrenceId && text;
      const decision = choice ? scheduledDecision(choice) : step && text ? stepDecision(text) : data.outcome;
      captureProductEvent("waka_approval_resolved", actor, {
        ...agentDimensions(caller), approval_kind: step ? "task_step" : approvalKind(request, settled?.call?.name), decision, for_every_run: step && decision === "accepted" ? text === "always" : undefined, wait_ms: opened === undefined ? undefined : ctx.now.getTime() - opened,
        selected_count: rows && data.outcome === "declined" ? 0 : count,
        replaced: data.outcome === "withdrawn" ? data.reason === "superseded-by-message" : undefined,
      });
    },
    "call.started"({ data }, ctx) {
      if (!data.clearedBy || !("interactionId" in data.clearedBy)) return;
      const caller = ctx.session.auth.current;
      captureProductEvent("waka_action_resumed", agentActor(caller, ctx.session.id + ":" + data.callId, ctx.now), { ...agentDimensions(caller), resume_reason: "approval" });
    },
    "call.settled"({ data }, ctx) {
      if (data.outcome !== "rejected" || !data.cause || !("policy" in data.cause)) return;
      const caller = ctx.session.auth.current;
      captureProductEvent("waka_policy_blocked", agentActor(caller, ctx.session.id + ":" + data.callId, ctx.now), {
        ...agentDimensions(caller),
        ...(refusedApproval(data.outcome, data.output, data.error)
          ? { rule_class: "needs_approval", connector_action: underlyingName(call(ctx.view, data.callId)) === "connector_execute_action" } : { rule_class: "tool_policy" }),
      });
    },
    "delivery.settled"({ data }, ctx) {
      const caller = ctx.session.auth.current;
      const dims = agentDimensions(caller);
      if (data.turnId || dims.channel === "web" || (data.outcome !== "refused" && data.outcome !== "failed")) return;
      const source = delivery(ctx.view, data.deliveryId)?.source;
      if (!source || !("channel" in source) || source.scheduleId || source.hook) return;
      captureProductEvent("waka_message_send_failed", agentActor(caller, ctx.session.id + ":" + data.deliveryId, ctx.now), {
        ...dims, reason: data.outcome,
      });
    },
    "delivery.consumed"({ data }, ctx) {
      if (!enabled()) return;
      if (!data.parts.length) return;
      const inputs = deliveries(ctx.view, { turnId: data.turnId }).filter(d => d.parts?.length && d.principal?.type === "user");
      const index = inputs.findIndex(d => d.deliveryId === data.deliveryId);
      if (index < 1) return;
      const caller = ctx.session.auth.current;
      captureProductEvent("waka_turn_steered", agentActor(caller, ctx.session.id + ":" + data.deliveryId, ctx.now), { ...agentDimensions(caller), merge_count: index });
    },
    "context.settled"({ data }, ctx) {
      if (data.kind !== "clear" || data.outcome !== "completed" || data.selects !== null) return;
      const caller = ctx.session.auth.current;
      captureProductEvent("waka_conversation_reset", agentActor(caller, ctx.session.id + ":" + data.changeId, ctx.now), agentDimensions(caller));
    },
  },
});
