import { defineHook } from "eve/hooks";
import { selectTaskTools } from "../lib/task-rollout";

export default defineHook({
  events: {
    async "turn.started"({ data }, { session }) {
      if (!session.parent && !session.schedule) await selectTaskTools(data.turnId, session.auth);
    },
  },
});
