import { calls, interactions, turn } from "eve/events";
import { defineHook } from "eve/hooks";

import { captureProductEvent } from "../../../../lib/analytics/product-server";
import { agentActor, agentDimensions } from "../../../lib/product-events";

/** One event per browser run. The main agent's hook already counts its turn and the approvals shown there. */
export default defineHook({
  events: {
    "turn.settled"({ data }, ctx) {
      const caller = ctx.session.auth.current;
      const { startedAt, endedAt } = turn(ctx.view, data.turnId) ?? {};
      captureProductEvent("waka_browser_run_finished", agentActor(caller, ctx.session.id, endedAt ? new Date(endedAt) : undefined), {
        ...agentDimensions(caller), outcome: data.outcome,
        step_count: calls(ctx.view, { turnId: data.turnId }).length,
        approved_count: interactions(ctx.view).filter(({ request, outcome }) => request.kind === "approval" && outcome === "accepted").length,
        duration_ms: startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : undefined,
      });
    },
  },
});
