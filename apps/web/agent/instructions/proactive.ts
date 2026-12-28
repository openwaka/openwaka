import { db } from "@waka/db";
import { defineDynamic, defineInstructions } from "eve/instructions";

import type { RoutineKind } from "../../lib/proactive-updates";
import { readProactivePost } from "../lib/slack-proactive-cache";
import { slackThreadTarget } from "../lib/slack-auth";
import { readTeamsProactivePost } from "../lib/teams-history";
import { memberScope } from "../lib/tool-support";

/** Gives a reply to a check-in or proposal the message it answers: the routine posted it outside this conversation.
 * It joins the history, because a newer post in a direct message would otherwise change the system prompt. */
export default defineDynamic(async (ctx) => {
  const auth = ctx.session.auth.current;
  const scope = memberScope(ctx.session.auth);
  if (!auth || !scope?.userId || auth.attributes.scheduledOccurrenceId) return null;
  const { orgId } = scope;
  const { slackThreadId: thread, teamsConnectionId: connectionId, teamsConversationId: conversation, teamsConversationType: type, teamsReplyToId: root } = auth.attributes;
  if (auth.authenticator === "waka-teams") {
    if (typeof connectionId !== "string" || typeof conversation !== "string" || auth.attributes.teamsExternalFingerprint !== undefined ||
        !(type === "personal" || (type === "channel" && typeof root === "string" && root))) return null;
    const answered = await ctx.memo(["proactive-post", ctx.turn?.id ?? null], async () => {
      const post = await readTeamsProactivePost({ orgId, connectionId, room: conversation.split(";messageid=")[0]! }, type === "channel" ? String(root) : undefined).catch(() => null);
      return post && { kind: post.kind, text: post.text }; // A memo holds JSON only, and the post has a Date.
    });
    return answered && defineInstructions({ role: "user", content: proactiveReplyGuidance(answered) });
  }
  if (auth.authenticator !== "waka-slack" || typeof thread !== "string") return null;
  const post = await ctx.memo(["proactive-post", ctx.turn?.id ?? null], async () => {
    const connection = await db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { id: true } });
    if (!connection) return null;
    const { channelId, threadTs } = slackThreadTarget(thread);
    return readProactivePost(connection.id, channelId, threadTs ?? "").catch(() => null);
  });
  return post && defineInstructions({ role: "user", content: proactiveReplyGuidance(post) });
});

export function proactiveReplyGuidance({ kind, text }: { kind: RoutineKind; text: string }) {
  return [
    `On your own initiative you sent this message here earlier (background, not a request): ${JSON.stringify(text)}`,
    "If the user's message is about something else, ignore this.",
    kind === "workflow_discovery"
      ? "It is a proposal only: nothing has been set up. If the user accepts it or shows interest, do not create a task, Doc or draft yet. First ask, in one short message, for whatever is still open: what exactly to include, when it should run, who receives it and where, and which sources to use. Suggest an answer where the proposal implies one. Create it only after they have answered."
      : "If the user accepts the offer, do that. Ask first if what to do, where or for whom is unclear.",
    "If they decline, accept it in one sentence.",
  ].join("\n");
}
