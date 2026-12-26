import { interaction } from "eve/events";
import { defineHook } from "eve/hooks";

import { openConnectLink } from "../../lib/connect-link";
import { forgetConnectOrigin, leaveConnectOrigin } from "../../lib/connect-origin";

/**
 * What a sign-in's end means for the chat behind its link. The turn that got its account needs no other message, even when
 * the answer to the page that finished it was lost. A sign-in can also end for its turn without an account, because the
 * person wrote something else, stopped the reply or let it time out. Its link may still work, and from now on the chat hears
 * about that in a message of its own.
 */
export default defineHook({
  events: {
    async "interaction.settled"({ data }, ctx) {
      const url = interaction(ctx.view, data.interactionId)?.request.signIn?.url;
      const token = url && /\/connect\/([A-Za-z0-9_-]+)$/.exec(url)?.[1];
      // An expired link still names the chat it came from.
      const link = token && openConnectLink(token, 0);
      if (!link) return;
      const note = data.outcome === "accepted" ? forgetConnectOrigin : leaveConnectOrigin;
      await note(link.callbackUrl).catch(() => console.warn("Could not note how a sign-in ended for its chat"));
    },
  },
});
