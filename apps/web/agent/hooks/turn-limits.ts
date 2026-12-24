import { usage } from "eve/events";
import { defineHook } from "eve/hooks";

import { answerTurn, turnMark } from "../lib/turn-limits";

/** Marks where each turn starts, and when a member answers it, for the per-turn limits in agent.ts. */
export default defineHook({
  events: {
    "turn.started"(_event, ctx) {
      const unattended = typeof ctx.session.auth.current?.attributes.scheduledOccurrenceId === "string";
      turnMark.update(() => ({
        costUsd: usage(ctx.view).total.costUsd ?? 0, activeSinceMs: Date.now(), ...(unattended && { unattended }),
      }));
    },
    "interaction.settled"({ data }, ctx) {
      turnMark.update(mark => mark && answerTurn(mark, data.response?.text, Date.now(), usage(ctx.view).total.costUsd ?? 0));
    },
  },
});
