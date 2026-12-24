import { defineHook, type HookContext } from "eve/hooks";

import { receiveGoalGrants, trackGoalApproval } from "../lib/goals";

const track = ({ data }: { data: { interactionId: string } }, ctx: HookContext) => trackGoalApproval(ctx.session.auth, ctx.view, data.interactionId)
  .catch(() => console.warn("Goal approval status could not be saved."));

export default defineHook({ events: {
  async "turn.started"(_event, ctx) {
    if (!ctx.session.parent) await receiveGoalGrants(ctx.session.auth);
  },
  "interaction.opened": track,
  "interaction.settled": track,
} });
