import { defineChannel, POST } from "eve/channels";

import { CONNECT_FOLLOW_UP_PATH, takeConnectOrigin } from "../../lib/connect-origin";
import { followUpConnection } from "../lib/connect-follow-up";

/**
 * A connection finished after its turn had moved on. The page that saw it finish calls this, because only the agent can
 * write to the chat. The body is sealed by our own servers and works once.
 */
export default defineChannel({
  routes: [POST(CONNECT_FOLLOW_UP_PATH, async (request: Request, { attachSession }) => {
    const origin = await takeConnectOrigin(await request.text());
    if (!origin) return new Response(null, { status: 404 });
    return new Response(null, { status: await followUpConnection(origin, attachSession) ? 202 : 410 });
  })],
});
