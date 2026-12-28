import { localNow } from "@waka/db";
import { defineDynamic, defineInstructions } from "eve/instructions";

import { memberPreferences } from "../lib/member-preferences";
import { reminderChatOf } from "../lib/identity";
import { memberScope } from "../lib/tool-support";

// The clock changes every minute, so it goes into the conversation history as one user-role line per turn instead of
// the system prompt, which every model call re-sends ahead of the cached history. The memo fixes it for the turn.
export default defineDynamic(async (ctx) => {
  const scope = memberScope(ctx.session.auth);
  const attrs = ctx.session.auth.current?.attributes;
  if (!scope?.userId || attrs?.scheduledOccurrenceId || (!attrs?.webAudience && !reminderChatOf(ctx.session.auth.current))) return null;
  const { timeZone } = await memberPreferences(ctx, scope);
  const now = await ctx.memo(["local-time", ctx.turn?.id ?? null, timeZone], () => localNow(ctx.now, timeZone));
  return defineInstructions({ role: "user", content: `The user's current local time is ${now} in ${timeZone}.` });
});
