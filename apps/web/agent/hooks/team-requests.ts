import { reply } from "eve/events";
import { defineHook } from "eve/hooks";
import { sessionIdentity } from "../lib/identity";
import { settleRequest } from "../lib/team-request-run";

export default defineHook({
  events: {
    "turn.paused"(_, ctx) {
      // An isolated run cannot collect approvals from a different chat session.
      if (ctx.session.auth.current?.attributes.teamRequestRecipientId) ctx.cancel("The team request needs additional input.");
    },
    async "turn.settled"({ data }, ctx) {
      const id = ctx.session.auth.current?.attributes.teamRequestRecipientId;
      if (typeof id !== "string") return;
      const { orgId, memberId, userId } = sessionIdentity({ current: ctx.session.auth.current ?? undefined });
      if (!memberId || !userId) return;
      const text = reply(ctx.view, data.turnId).flatMap(part =>
        part.kind === "text" && !part.interrupted && typeof part.value === "string" ? [part.value] : []).join("\n");
      await settleRequest({ organizationId: orgId, memberId, userId }, id, text, data.outcome !== "completed");
      ctx.end("Team request settled.");
    },
  },
});
