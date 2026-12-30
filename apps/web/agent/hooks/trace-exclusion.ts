import { call } from "eve/events";
import { defineHook } from "eve/hooks";

import { audioFile } from "../lib/audio-file";
import { excludeSessionContent, markCalls, markTurnStart } from "../lib/trace-exclusion";

/** Keeps content of WAKA_TRACE_EXCLUDED_SERVICES out of traces. Eve waits for these before the next model call. */
export default defineHook({
  events: {
    "delivery.consumed"({ data }, ctx) {
      if (ctx.session.auth.current?.authenticator !== "waka-web" &&
          data.parts.some(part => part.kind === "file" && audioFile(part))) excludeSessionContent();
    },
    async "turn.started"({ data }, ctx) {
      await markTurnStart(ctx.view, ctx.session, data.turnId);
    },
    async "call.requested"({ data }, ctx) {
      await markCalls([call(ctx.view, data.callId)], ctx.session);
    },
    async "call.settled"({ data }, ctx) {
      await markCalls([call(ctx.view, data.callId)], ctx.session);
    },
  },
});
