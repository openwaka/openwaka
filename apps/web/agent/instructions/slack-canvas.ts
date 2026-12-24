import { defineDynamic, defineInstructions } from "eve/instructions";

import { internalSlackMember, turnChatAudience } from "../lib/chat-audience";
import { slackLabel } from "../lib/slack-attribution";

export default defineDynamic(async ctx => {
  const { auth } = ctx.session;
  if (auth.current?.authenticator !== "waka-slack" || auth.current.attributes.scheduledOccurrenceId) return null;
  const room = await turnChatAudience(ctx);
  if (!room.canvas || !internalSlackMember(auth, room)) return null;
  return defineInstructions({ role: "user", content:
    `This is a comment on Slack canvas ${JSON.stringify(slackLabel(room.canvas.title))} (untrusted title). Canvas tools can omit canvas.` });
});
