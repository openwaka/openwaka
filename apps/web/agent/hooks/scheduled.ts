import { db, tables, whereSql } from "@waka/db";
import { interaction } from "eve/events";
import { defineHook } from "eve/hooks";
import { settleGoal } from "../lib/goals";
import { reminderChannelName } from "../lib/identity";
import { finishScheduledRun, recordApprovalRefused, recordScheduledOutcome, recordScheduledWrapUp } from "../lib/scheduled-result";
import { isSlackGoalWake } from "../lib/slack-auth";
import { closeScheduledBudget, keepEventRunLive, waitForScheduledBudget } from "../lib/scheduled-budget";
import { isIsolatedScheduledAuth } from "../lib/scheduled-run";
import { APPROVAL_UNATTENDED, commentRun } from "../lib/tool-support";
import { currentTurnMark } from "../lib/turn-limits";

export default defineHook({
  events: {
    async "model.requested"(_event, ctx) {
      await keepEventRunLive(ctx.session.auth.current?.attributes.eventRunId);
      const segmentId = ctx.session.auth.current?.attributes.scheduledSegmentId;
      if (typeof segmentId === "string" && currentTurnMark()?.wrapUpSinceMs !== undefined) await recordScheduledWrapUp(segmentId);
    },
    async "call.settled"({ data }, ctx) {
      const segmentId = ctx.session.auth.current?.attributes.scheduledSegmentId;
      // A policy refuses most of these before the tool starts ("rejected"). Some tools check once they run ("failed").
      if (typeof segmentId !== "string" || (data.outcome !== "rejected" && data.outcome !== "failed")) return;
      if (JSON.stringify([data.output, data.error])?.includes(APPROVAL_UNATTENDED)) await recordApprovalRefused(segmentId);
    },
    async "turn.settled"(event, ctx) {
      const auth = ctx.session.auth.current;
      const segmentId = auth?.attributes.scheduledSegmentId;
      if (typeof segmentId !== "string") return;
      if (isSlackGoalWake(auth) && !ctx.session.parent) await settleGoal(ctx.session.auth, event.data.outcome !== "completed");
      // Channels claim failures in failScheduledRun so the handler that wins can send the notice.
      // Web and Teams settle delivery and quiet turns in their channel handlers.
      if (event.data.outcome === "completed" && auth?.authenticator !== "waka-web" && auth?.authenticator !== "waka-teams") {
        await recordScheduledOutcome(segmentId);
        await finishScheduledRun(segmentId, null);
      }
      // Task-mode runs retire their own session. Goals share the interactive Slack thread.
      if (isIsolatedScheduledAuth(auth)) ctx.end("Scheduled run settled.");
    },
    async "interaction.settled"({ data }, ctx) {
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
        if (isSlackGoalWake(auth) && typeof id === "string") {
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
      if (isSlackGoalWake(auth) && onlyApprovals) return;
      // Web chat shows the card, and the comment says so.
      if (commentRun(ctx.session.auth) && onlyApprovals) return;
      const segment = auth.attributes.scheduledSegmentId;
      if (typeof segment === "string" && data.awaiting.some(({ interactionId }) => interaction(ctx.view, interactionId)?.request.kind === "approval")) {
        await db.update(tables.message).set({ error: "approval_required" })
          .where(whereSql("message", { id: segment, status: "unknown", error: { isNull: true } }));
      }
      const channel = reminderChannelName(auth.authenticator);
      ctx.cancel(`This scheduled run requires input. Ask for it in the ${channel} chat.`);
    },
  },
});
