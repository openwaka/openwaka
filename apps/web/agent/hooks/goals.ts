import { defineHook, type HookContext } from "eve/hooks";

import { webTurnAllowed } from "../lib/web-conversation";
import { receiveGoalGrants, trackGoalApproval } from "../lib/goals";

const track = ({ data }: { data: { interactionId: string } }, ctx: HookContext) => trackGoalApproval(ctx.session.auth, ctx.view, data.interactionId)
  .catch(() => console.warn("Goal approval status could not be saved."));

export default defineHook({ events: {
  async "turn.started"(_event, ctx) {
    if (!ctx.session.parent) await receiveGoalGrants(ctx.session.auth);
  },
  async "interaction.opened"(event, ctx) {
    // Cover every Eve interaction, including sign-in, questions and budgets. The web
    // channel renders one localized refusal instead of making the request actionable.
    if (ctx.session.auth.current?.attributes.webParticipant) {
      ctx.cancel("Only the goal owner can approve here.");
      return;
    }
    if (!await webTurnAllowed(ctx.session.auth.current)) {
      ctx.cancel("The goal audience changed.");
      return;
    }
    return track(event, ctx);
  },
  "interaction.settled": track,
} });
