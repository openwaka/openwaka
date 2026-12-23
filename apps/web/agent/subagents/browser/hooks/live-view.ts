import { calls } from "eve/events";
import { defineHook } from "eve/hooks";

import { removeLiveBrowser } from "../../../../lib/browser-live";
import { keepSignIns } from "../../../lib/cloud-browser";

/** The browser's only turn is over. Its page closes, and then Eve deletes its sandbox, so this is the last time to read it. */
export default defineHook({
  events: {
    async "turn.settled"({ data }, ctx) {
      await removeLiveBrowser(ctx.session.id);
      if (!calls(ctx.view, { turnId: data.turnId }).some(({ name }) => name === "browser_open")) return;
      await keepSignIns({ session: ctx.session, getSandbox: () => ctx.getSandbox(), abortSignal: AbortSignal.timeout(20_000) });
    },
  },
});
