import { defineChannel, POST } from "eve/channels";
import { receiveAppEvent } from "../lib/app-events";

export default defineChannel({
  routes: [POST("/eve/v1/app-events", receiveAppEvent)],
});
