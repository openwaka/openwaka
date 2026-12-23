import { db, tables, whereSql } from "@waka/db";
import { interaction } from "eve/events";
import { defineHook } from "eve/hooks";
import { settleGoal } from "../lib/goals";
import { reminderChannelName } from "../lib/identity";
import { finishScheduledRun, recordScheduledOutcome, recordScheduledWrapUp } from "../lib/scheduled-result";
import { isSlackGoalWake } from "../lib/slack-auth";
import { isIsolatedScheduledAuth } from "../lib/scheduled-run";
import { currentTurnMark } from "../lib/turn-limits";

export default defineHook({
  events: {
    async "model.requested"(_event, ctx) {
      const segmentId = ctx.session.auth.current?.attributes.scheduledSegmentId;
      if (typeof segmentId === "string" && currentTurnMark()?.wrapUpSinceMs !== undefined) await recordScheduledWrapUp(segmentId);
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
    async "turn.paused"({ data }, ctx) {
      const auth = ctx.session.auth.current;
      if (!auth?.attributes.scheduledOccurrenceId) return;
      if (data.awaiting.some(({ interactionId }) => interaction(ctx.view, interactionId)?.request.kind === "budget")) {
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
      if (isSlackGoalWake(auth) && data.awaiting.length &&
          data.awaiting.every(({ interactionId }) => interaction(ctx.view, interactionId)?.request.kind === "approval")) return;
      const channel = reminderChannelName(auth.authenticator);
      ctx.cancel(`This scheduled run requires input. Ask for it in the ${channel} chat.`);
    },
  },
});
