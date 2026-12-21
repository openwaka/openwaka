import { defineHook } from "eve/hooks";
import { recordWorkspaceActivity } from "../lib/workspace-activity";

export default defineHook({
  events: {
    async "turn.started"(_event, ctx) {
      const attrs = ctx.session.auth.current?.attributes;
      if (!attrs?.userId || attrs.scheduledOccurrenceId || attrs.webIntroduction || typeof attrs.orgId !== "string") return;
      await recordWorkspaceActivity(attrs.orgId, ctx.now).catch(() => console.warn("Could not record workspace activity"));
    },
  },
});
