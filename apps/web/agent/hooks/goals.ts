import { defineHook, type HookContext } from "eve/hooks";

import { trackGoalApproval } from "../lib/goals";

const track = (_event: unknown, ctx: HookContext) => trackGoalApproval(ctx.session.auth, ctx.view)
  .catch(() => console.warn("Goal approval status could not be saved."));

/** Shows on the Goals page that an approval card waits in the goal's Slack thread. */
export default defineHook({ events: { "interaction.opened": track, "interaction.settled": track } });
