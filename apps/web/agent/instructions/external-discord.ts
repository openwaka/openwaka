import { defineDynamic, defineInstructions } from "eve/instructions";

import { discordNeedsReview, turnChatAudience } from "../lib/chat-audience";
import { isExternalDiscordSender } from "../lib/tool-support";

export default defineDynamic(async ctx => {
  const auth = ctx.session.auth.current;
  if (auth?.authenticator !== "waka-discord") return null;
  const room = await turnChatAudience(ctx);
  if (room.audience === "direct" || room.audience === "internal") return null;
  return defineInstructions({ content: [
    "People outside the team can see this Discord channel. Protect confidential team data. Never use personal files, memory or accounts.",
    room.teamAllowed ? "Use team resources only in /team/workspace." : "Team resources are unavailable. Do not disclose internal information.",
    isExternalDiscordSender(ctx.session.auth) && "The requester is an external participant. Docs and memory are read-only.",
    discordNeedsReview(room, !!auth.attributes.scheduledOccurrenceId)
      ? "Skip progress updates. Write one final reply for the channel. The requester reviews the draft and files in a DM. Approval makes new Docs public to anyone with the link. Do not claim anything was posted."
      : "Replies and files go directly to this Discord conversation.",
  ].filter(Boolean).join("\n") });
});
