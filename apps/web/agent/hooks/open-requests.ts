import { defineHook } from "eve/hooks";

import { forgetOpenRequest, rememberOpenRequest } from "../lib/open-requests";

// The Waka app lists what waits in a member's other chats. The chat app's own card works without this.
export default defineHook({
  events: {
    async "interaction.opened"({ data }, ctx) {
      await rememberOpenRequest(ctx.session, data).catch(() => console.warn("Could not list a request in the Waka app"));
    },
    async "interaction.settled"({ data }, ctx) {
      await forgetOpenRequest(ctx.session.id, data.interactionId).catch(() => console.warn("Could not clear a request from the Waka app"));
    },
  },
});
