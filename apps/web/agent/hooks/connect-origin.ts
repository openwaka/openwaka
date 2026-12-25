import { interaction } from "eve/events";
import { defineHook } from "eve/hooks";

import { openConnectLink } from "../../lib/connect-link";
import { leaveConnectOrigin } from "../../lib/connect-origin";

/**
 * A sign-in that ended for its turn without an account, because the person wrote something else, stopped the reply or let
 * it time out. Its link may still work, and from now on the chat hears about that in a message of its own.
 */
export default defineHook({
  events: {
    async "interaction.settled"({ data }, ctx) {
      if (data.outcome === "accepted") return;
      const url = interaction(ctx.view, data.interactionId)?.request.signIn?.url;
      const token = url && /\/connect\/([A-Za-z0-9_-]+)$/.exec(url)?.[1];
      // An expired link still names the chat it came from.
      const link = token && openConnectLink(token, 0);
      if (link) await leaveConnectOrigin(link.callbackUrl).catch(() => console.warn("Could not note that a chat went on without its sign-in"));
    },
  },
});
