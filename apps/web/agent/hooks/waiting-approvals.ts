import { defineHook } from "eve/hooks";

import { removeSessionApprovals, removeWaitingApproval } from "../../lib/waiting-approvals";

const failed = () => console.warn("A waiting approval could not be cleared");

/** An answered, withdrawn or cancelled card leaves the Activity page. checkWaitingApprovals covers one missed here. */
export default defineHook({
  events: {
    "interaction.settled": ({ data }, ctx) => removeWaitingApproval(ctx.session.id, data.interactionId).catch(failed),
    "session.ended": (_event, ctx) => removeSessionApprovals(ctx.session.id).catch(failed),
  },
});
