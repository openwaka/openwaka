import { usage } from "eve/events";
import { defineHook } from "eve/hooks";

import { turnMark } from "../lib/turn-limits";

/** Marks where each turn starts, and when a member answers it, for the per-turn limits in agent.ts. */
export default defineHook({
  events: {
    "turn.started"(_event, ctx) {
      turnMark.update(() => ({ costUsd: usage(ctx.view).total.costUsd ?? 0, activeSinceMs: Date.now() }));
    },
    "interaction.settled"() {
      turnMark.update((mark) => mark && { ...mark, activeSinceMs: Date.now() });
    },
  },
});
