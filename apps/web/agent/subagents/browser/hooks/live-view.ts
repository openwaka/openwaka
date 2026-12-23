import { defineHook } from "eve/hooks";

import { removeLiveBrowser } from "../../../../lib/browser-live";

/** The browser's only turn is over and Eve deletes its sandbox, so its page closes too. */
export default defineHook({
  events: { "turn.settled": (_event, ctx) => removeLiveBrowser(ctx.session.id) },
});
