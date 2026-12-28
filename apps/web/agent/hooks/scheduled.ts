import { underlyingName } from "../integrations/routing";
import { db, tables, whereSql } from "@waka/db";
import { call, calls, interaction, interactions } from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";
import { settleGoal } from "../lib/goals";
import { reminderChannelName } from "../lib/identity";
import { startSteps, stepRequested, stepSettled, stepsOf, stepsRecovered, stepsWaiting, trackSteps } from "../lib/run-steps";
import { finishScheduledRun, recordApprovalRefused, recordScheduledOutcome, recordScheduledWrapUp, recordToolUse } from "../lib/scheduled-result";
import { isGoalWake } from "../lib/goal-auth";
import { countAsk, recordAnswer } from "../lib/scheduled-ask";
import { askedStep, closeScheduledBudget, hasScheduledCard, keepEventRunLive, releaseStep, waitForScheduledBudget, waitForStep } from "../lib/scheduled-budget";
import { isIsolatedScheduledAuth } from "../lib/scheduled-run";
import { keepStoppedRun } from "../lib/stopped-run";
import { commentRun, refusedApproval } from "../lib/tool-support";
import { currentTurnMark } from "../lib/turn-limits";

// Ending silently, reporting a problem and remembering are no work that a result is made of. Memory tools are named after their slot.
const NOT_WORK = /^(?:no_reply|report_problem)$|^(?:channel|organization|personal|task)__/;

/** The segment of a scheduled task's run, whose steps are listed. Null for any other turn. */
function taskSegment({ auth, parent }: HookContext["session"]) {
  const attrs = auth.current?.attributes;
  const id = attrs?.scheduledSegmentId;
  return typeof id === "string" && attrs?.scheduledOccurrenceId && !attrs.eventRunId && !attrs.goalId && !parent ? id : null;
}

function recoverSteps({ session, view }: HookContext, turnId: string) {
  const segmentId = taskSegment(session);
  if (!segmentId) return;
  // The run's first step was interrupted, which took the list itself.
  if (!stepsOf(segmentId)) startSteps(segmentId);
  trackSteps(run => {
    const unapproved = new Set(interactions(view).flatMap(({ request, outcome, call }) =>
      request.kind === "approval" && outcome !== "accepted" && call ? [call.callId] : []));
    return stepsRecovered(run, calls(view, { turnId }).filter(call => call.kind !== "skill").map(call => ({
      id: call.callId, name: call.name, input: call.input, output: call.output,
      // Eve records an invalid input as an error in place of the input. A large input is a reference.
      invalid: call.state === "failed" && call.input === undefined && !call.inputRef,
      // A call that never got its approval did not start, however it ended.
      outcome: (call.state !== "completed" && unapproved.has(call.callId)) || refusedApproval(call.state, call.output, call.error) ? "refused" : call.state,
    })));
  });
}

/** The call that a scheduled run asks its creator about, when this request is about one. */
async function askedCall({ session, view }: HookContext, interactionId: string) {
  const request = interaction(view, interactionId);
  if (!request?.call || request.request.kind !== "approval" || !hasScheduledCard(session.auth.current, request.request)) return null;
  const step = await askedStep(session.id, request.call.callId);
  return step ? { occurrenceId: String(session.auth.current!.attributes.scheduledOccurrenceId), step } : null;
}

export default defineHook({
  events: {
    async "interaction.opened"({ data }, ctx) {
      const asked = await askedCall(ctx, data.interactionId);
      if (asked) countAsk(asked.occurrenceId);
    },
    "turn.started"(_event, ctx) {
      startSteps(taskSegment(ctx.session));
    },
    "call.requested"({ data }) {
      if (data.capability.kind === "skill") return;
      trackSteps(run => stepRequested(run, data.callId, data.capability.name, data.input, !!data.inputError));
    },
    async "model.requested"(_event, ctx) {
      // Here as well, because a channel can save the run before this hook sees the turn settle.
      recoverSteps(ctx, ctx.session.turn.id);
      await keepEventRunLive(ctx.session.auth.current?.attributes.eventRunId);
      const segmentId = ctx.session.auth.current?.attributes.scheduledSegmentId;
      if (typeof segmentId === "string" && currentTurnMark()?.wrapUpSinceMs !== undefined) await recordScheduledWrapUp(segmentId);
    },
    async "call.settled"({ data }, ctx) {
      const segmentId = ctx.session.auth.current?.attributes.scheduledSegmentId;
      const refused = refusedApproval(data.outcome, data.output, data.error);
      trackSteps(run => stepSettled(run, data.callId, refused ? "refused" : data.outcome, data.output));
      if (refused && typeof segmentId === "string") await recordApprovalRefused(segmentId);
      // Eve checks the request again after the answer, so the task's card stays with its call until the call ends.
      if (hasScheduledCard(ctx.session.auth.current, { kind: "approval" }) && underlyingName(call(ctx.view, data.callId)) === "connector_execute_action") {
        await releaseStep({ sessionId: ctx.session.id, callId: data.callId });
      }
    },
    async "turn.settled"(event, ctx) {
      const auth = ctx.session.auth.current;
      const segmentId = auth?.attributes.scheduledSegmentId;
      if (typeof segmentId !== "string") return;
      if (isGoalWake(auth) && !ctx.session.parent) await settleGoal(ctx.session.auth, event.data.outcome !== "completed");
      // Channels claim failures in failScheduledRun so the handler that wins can send the notice.
      // Web and Teams settle delivery and quiet turns in their channel handlers.
      if (event.data.outcome === "completed" && auth?.authenticator !== "waka-web" && auth?.authenticator !== "waka-teams") {
        await recordScheduledOutcome(segmentId);
        await finishScheduledRun(segmentId, null);
      }
      recoverSteps(ctx, event.data.turnId);
      if (stepsOf(segmentId)?.steps.some(step => !NOT_WORK.test(step.name))) await recordToolUse(segmentId);
      // Before the session ends, because its steps go with it.
      if (!ctx.session.parent) await keepStoppedRun(segmentId, event.data.outcome === "completed" ? null : event.data.error?.code ?? "eve_turn_cancelled");
      // Task-mode runs retire their own session. Goals share their interactive thread.
      if (isIsolatedScheduledAuth(auth)) ctx.end("Scheduled run settled.");
    },
    async "interaction.settled"({ data }, ctx) {
      const asked = await askedCall(ctx, data.interactionId);
      if (asked) recordAnswer(asked.occurrenceId, asked.step, data.response?.text);
      if (ctx.session.auth.current?.attributes.scheduledOccurrenceId) await closeScheduledBudget(data.interactionId);
    },
    async "turn.paused"({ data }, ctx) {
      const auth = ctx.session.auth.current;
      if (!auth?.attributes.scheduledOccurrenceId) return;
      const budget = data.awaiting.find(({ interactionId }) => interaction(ctx.view, interactionId)?.request.kind === "budget");
      if (budget) {
        if (currentTurnMark()?.checkpoint) {
          await keepEventRunLive(auth.attributes.eventRunId, true);
          await waitForScheduledBudget({ auth, sessionId: ctx.session.id, interactionId: budget.interactionId });
          return;
        }
        const id = auth.attributes.scheduledSegmentId;
        if (isGoalWake(auth) && typeof id === "string") {
          await recordScheduledOutcome(id, "partial");
          await finishScheduledRun(id, null);
          await settleGoal(ctx.session.auth);
          ctx.cancel("Continue the goal on its next check.");
          return;
        }
        // Eve cancels without an error code. Preserve the reason before cancellation, leaving the segment open.
        if (typeof id === "string") {
          await db.update(tables.message).set({ error: "turn_limit_reached" })
            .where(whereSql("message", { id, status: "unknown", error: { isNull: true } }));
        }
        ctx.cancel("This scheduled run reached its usage limit.");
        return;
      }
      // The posted approval completes the scheduler receipt. Eve keeps the call and the turn open.
      const onlyApprovals = data.awaiting.length > 0 &&
        data.awaiting.every(({ interactionId }) => interaction(ctx.view, interactionId)?.request.kind === "approval");
      if (isGoalWake(auth) && (onlyApprovals || (auth.authenticator === "waka-web" &&
          data.awaiting.every(({ interactionId }) => ["approval", "question"].includes(interaction(ctx.view, interactionId)?.request.kind ?? ""))))) return;
      // Web chat shows the card, and the comment says so.
      if (commentRun(ctx.session.auth) && onlyApprovals) return;
      if (onlyApprovals && (await Promise.all(data.awaiting.map(({ interactionId }) => askedCall(ctx, interactionId)))).every(Boolean)) {
        for (const { interactionId } of data.awaiting) await waitForStep({ auth, sessionId: ctx.session.id, interactionId });
        return;
      }
      const segment = auth.attributes.scheduledSegmentId;
      if (typeof segment === "string" && data.awaiting.some(({ interactionId }) => interaction(ctx.view, interactionId)?.request.kind === "approval")) {
        await db.update(tables.message).set({ error: "approval_required" })
          .where(whereSql("message", { id: segment, status: "unknown", error: { isNull: true } }));
      }
      const waiting = data.awaiting.flatMap(({ interactionId }) => interaction(ctx.view, interactionId) ?? []);
      trackSteps(run => stepsWaiting(run,
        calls(ctx.view).filter(item => item.state === "approval").map(item => item.callId), waiting[0]?.request.prompt));
      const channel = reminderChannelName(auth.authenticator);
      ctx.cancel(`This scheduled run requires input. Ask for it in the ${channel} chat.`);
    },
  },
});
