import { defineHook } from "eve/hooks";

import { recordHumanActivity } from "../../lib/proactive-updates";
import { memberScope } from "../lib/tool-support";

/**
 * Records that a member wrote to Waka, on any channel. Scheduled and event runs carry `scheduledOccurrenceId`, and
 * outside Slack participants are not members, so neither counts. The Slack route records messages Waka only hears.
 */
export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      const auth = ctx.session.auth;
      const scope = memberScope(auth);
      if (!scope?.userId || auth.current?.attributes.scheduledOccurrenceId) return;
      await recordHumanActivity(scope.orgId).catch(() => console.warn("Could not record team activity"));
    },
  },
});
