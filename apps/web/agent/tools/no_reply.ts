import { calls, interactions } from "eve/events";
import { noReply } from "eve/tools/no_reply";
import { defineDynamic } from "eve/tools";

import { sharedTeamsChat } from "../lib/chat-audience";
import { isGoalWake, MESSAGE_FIRST } from "../lib/goal-auth";
import { isExternalSlackSender, type MemberAuth } from "../lib/tool-support";

/** Slack and Teams conversations where Waka also hears messages that do not mention it. */
function hearsFollowUps(auth: MemberAuth) {
  const thread = auth.current?.attributes.slackThreadId;
  return sharedTeamsChat(auth) || (typeof thread === "string" && !thread.startsWith("D") && !isExternalSlackSender(auth));
}

// Offered for a mention too, and refused when called: adding or removing a tool between two messages of a thread makes
// the provider re-read the whole conversation at full price.
const followUpsOnly: typeof noReply = {
  ...noReply,
  execute(input, ctx) {
    const attrs = ctx.session.auth.current?.attributes;
    if (attrs?.slackFollow !== "true" && attrs?.teamsFollow !== "true") throw new Error("This message is addressed to you. Reply to it.");
    return noReply.execute!(input, ctx);
  },
};

// Someone who writes to Waka or answers it during a scheduled run gets a reply, even when the check itself finds nothing.
const scheduled = (unresolved: boolean, answered: boolean): typeof noReply => ({
  ...noReply,
  execute(input, ctx) {
    if (unresolved) throw new Error("You reported a problem that is not resolved. Explain it in your final reply.");
    if (answered || ctx.session.auth.steeredBy?.some(({ attributes }) => attributes.slackFollow !== "true" && attributes.teamsFollow !== "true")) {
      throw new Error("Someone wrote to you during this run. Answer them in your final reply. Text sent alongside a tool call does not reach them.");
    }
    return noReply.execute!(input, ctx);
  },
});

// Scheduled runs, and Slack or Teams replies that reached Waka without a mention, may end without posting.
export default defineDynamic((ctx) => {
  const attrs = ctx.session.auth.current?.attributes;
  if (!attrs?.scheduledOccurrenceId) return hearsFollowUps(ctx.session.auth) ? followUpsOnly : null;
  // An unresolved check requires an explanation in the same channel. A later verified recovery may be silent. It is
  // refused when called, because without it in the list the provider re-reads the whole conversation in the middle of a run.
  const report = ctx.turn && ctx.view && calls(ctx.view, { turnId: ctx.turn.id, name: "report_problem" })
    .findLast(call => call.state === "completed");
  const input = report?.input;
  const unresolved = !!report && !(input && typeof input === "object" && "outcome" in input && input.outcome === "completed");
  // In a web goal conversation words answer a request, which Eve does not count as a message in `steeredBy`.
  return scheduled(unresolved, Boolean(attrs.webThreadId && isGoalWake(ctx.session.auth.current) && ctx.turn && ctx.view && interactions(ctx.view).some(item => item.turnId === ctx.turn!.id && item.answer && item.answer.text !== MESSAGE_FIRST)));
});
