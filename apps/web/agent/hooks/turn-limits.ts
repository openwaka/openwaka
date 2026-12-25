import { usage } from "eve/events";
import { defineHook } from "eve/hooks";

import { answerTurn, markTurn, turnMark } from "../lib/turn-limits";

/** Marks where each turn starts, and when a member answers it, for the per-turn limits in agent.ts. */
export default defineHook({
  events: {
    "turn.started"(_event, ctx) {
      markTurn(ctx);
    },
    "interaction.settled"({ data }, ctx) {
      turnMark.update(mark => mark && answerTurn(mark, data.response?.text, Date.now(), usage(ctx.view).total.costUsd ?? 0));
    },
  },
});
