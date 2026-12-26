import { defineChannel, POST } from "eve/channels";

import { CONNECT_FOLLOW_UP_PATH, takeConnectOrigin } from "../../lib/connect-origin";
import { followUpConnection } from "../lib/connect-follow-up";

/**
 * A connection finished after its turn had moved on. The page that saw it finish calls this, because only the agent can
 * write to the chat. The body is sealed by our own servers and works once, unless the chat could not be reached (503).
 */
export default defineChannel({
  routes: [POST(CONNECT_FOLLOW_UP_PATH, async (request: Request, { attachSession }) => {
    const taken = await takeConnectOrigin(await request.text());
    if (!taken) return new Response(null, { status: 404 });
    try {
      return new Response(null, { status: await followUpConnection(taken.origin, attachSession, taken.idempotencyKey) ? 202 : 410 });
    } catch (error) {
      console.warn("Could not write to a chat about its connection", error instanceof Error ? error.name : "unknown");
      await taken.restore();
      return new Response(null, { status: 503 });
    }
  })],
});
