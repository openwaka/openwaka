import { deliveries } from "eve/events";
import { defineDynamic, defineInstructions } from "eve/instructions";

import { slackConnectionForTeam } from "../../lib/slack-connection";
import { internalSlackMember, turnChatAudience } from "../lib/chat-audience";
import { slackThreadTarget } from "../lib/slack-auth";
import { slackMessageLink, slackWorkspaceOrigin } from "../lib/slack-message-links";

// Only the timestamps Eve supplied with this mention can become sources. Never parse message text.
export default defineDynamic(async ctx => {
  const { auth } = ctx.session;
  const address = auth.current?.attributes.slackThreadId;
  if (!ctx.turn || auth.current?.authenticator !== "waka-slack" || typeof address !== "string") return null;
  const timestamps = deliveries(ctx.view, { turnId: ctx.turn.id }).flatMap(({ metadata }) =>
    Array.isArray(metadata?.slackThreadMessages) ? metadata.slackThreadMessages : []);
  if (!timestamps.length) return null;
  const room = await turnChatAudience(ctx);
  const member = internalSlackMember(auth, room);
  if (!member || (room.audience !== "public" && room.audience !== "private")) return null;
  const { channelId, threadTs } = slackThreadTarget(address);
  const connection = await slackConnectionForTeam(member.teamId).catch(() => null);
  if (!threadTs || connection?.organizationId !== member.orgId) return null;
  const origin = await slackWorkspaceOrigin(connection);
  const links = [...new Set(timestamps)].flatMap(ts => {
    const link = typeof ts === "string" && slackMessageLink(origin, channelId, ts, threadTs);
    return link ? [ts + " " + link] : [];
  });
  return links.length ? defineInstructions({ role: "user", content: "Slack thread sources by message_ts:\n" + links.join("\n") }) : null;
});
