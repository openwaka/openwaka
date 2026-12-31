import { defineHook } from "eve/hooks";

import { forgetPrivateChat, rememberPrivateChat } from "../lib/private-chats";

// Lets a member carry on in the Waka app with what they said in another chat app. That chat works without this.
export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      await rememberPrivateChat(ctx.session).catch(() => console.warn("Could not remember a private chat for the Setall app"));
    },
    async "session.ended"(_event, ctx) {
      await forgetPrivateChat(ctx.session).catch(() => console.warn("Could not forget an ended private chat"));
    },
  },
});
