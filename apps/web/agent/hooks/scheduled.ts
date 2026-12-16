import { defineHook } from "eve/hooks";
import { reminderChannelName } from "../lib/identity";
import { finishScheduledRun } from "../lib/scheduled-result";
import { isIsolatedScheduledAuth } from "../lib/scheduled-run";

export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      const auth = ctx.session.auth.current;
      const segmentId = auth?.attributes.scheduledSegmentId;
      if (typeof segmentId !== "string") return;
      const error = event.data.outcome === "completed" ? null : event.data.error?.code ?? "eve_turn_cancelled";
      // Web persists history and Discord drains staged files before recording completion.
      if (auth?.authenticator !== "waka-web" && auth?.authenticator !== "waka-discord") await finishScheduledRun(segmentId, error);
      // Conversation-mode runs share the chat's session; task-mode runs (every team run) retire their own session.
      if (isIsolatedScheduledAuth(auth)) ctx.end("Scheduled run settled.");
    },
    "turn.paused"(_event, ctx) {
      const auth = ctx.session.auth.current;
      if (!auth?.attributes.scheduledOccurrenceId) return;
      const channel = reminderChannelName(auth.authenticator);
      ctx.cancel(`This scheduled run requires input. Ask for it in the ${channel} chat.`);
    },
  },
});
