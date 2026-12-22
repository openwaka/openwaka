import { defineChannel, POST } from "eve/channels";

import { receiveWebhook } from "../lib/event-dispatch";

export default defineChannel({
  routes: [POST("/eve/v1/events/:sourceId", receiveWebhook)],
});
