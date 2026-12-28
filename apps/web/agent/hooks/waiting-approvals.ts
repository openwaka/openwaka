import { settleWaitingApproval } from "@waka/db";
import { interaction } from "eve/events";
import { defineHook } from "eve/hooks";

import { removeSessionApprovals } from "../../lib/waiting-approvals";
import { approvalOutcome } from "../lib/waiting-approvals";

const failed = () => console.warn("A waiting approval could not be settled");

/** An answered, withdrawn or cancelled card moves to the history of the Activity page. checkWaitingApprovals covers one missed here. */
export default defineHook({
  events: {
    async "interaction.settled"({ data }, ctx) {
      const kind = ctx.view && interaction(ctx.view, data.interactionId)?.request.kind;
      await settleWaitingApproval(ctx.session.id, data.interactionId, approvalOutcome({ outcome: data.outcome, text: data.response?.text }, kind)).catch(failed);
    },
    async "session.ended"(_event, ctx) {
      await removeSessionApprovals(ctx.session.id, (id) => {
        const item = ctx.view && interaction(ctx.view, id);
        return item?.outcome ? approvalOutcome({ outcome: item.outcome, text: item.answer?.text }, item.request.kind) : "withdrawn";
      }).catch(failed);
    },
  },
});
