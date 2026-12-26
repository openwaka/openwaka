import { defineHook } from "eve/hooks";

import { recordHumanActivity } from "../../lib/proactive-updates";
import { CONTINUED_REQUEST } from "../lib/stopped-requests";
import { memberScope } from "../lib/tool-support";

/**
 * Records that a member wrote to Waka, on any channel. Scheduled and event runs carry `scheduledOccurrenceId`, a request
 * that continues after a top-up carries CONTINUED_REQUEST, and outside Slack participants are not members, so none of them
 * count. The Slack route records messages Waka only hears.
 */
export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      const auth = ctx.session.auth;
      const scope = memberScope(auth);
      if (!scope?.userId || auth.current?.attributes.scheduledOccurrenceId || auth.current?.attributes[CONTINUED_REQUEST] !== undefined) return;
      await recordHumanActivity(scope.orgId).catch(() => console.warn("Could not record team activity"));
    },
  },
});
