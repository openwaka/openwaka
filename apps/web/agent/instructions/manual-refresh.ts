import { calls, deliveries, type UserPart } from "eve/events";
import { defineDynamic, defineInstructions } from "eve/instructions";

import { messageText } from "../lib/message-text";

// Text that came with a file asks about that file, so it is not the same question.
const question = (parts?: readonly UserPart[]) => parts?.length === 1 ? messageText(parts) : "";

// An identical question after a connection change is a new lookup. Use the earlier tool
// decision rather than a list of service names or language-specific intent keywords.
export default defineDynamic(ctx => {
  if (!ctx.turn || ctx.session.auth.current?.attributes.scheduledOccurrenceId) return null;
  const lookups = calls(ctx.view, { name: "manual" });
  if (!lookups.length || lookups.some(call => call.turnId === ctx.turn!.id)) return null;
  const current = question(ctx.turn.input);
  const previous = new Set(lookups.map(call => call.turnId));
  if (!current || !deliveries(ctx.view).some(delivery =>
    previous.has(delivery.turnId) && question(delivery.parts) === current)) return null;
  return defineInstructions({ role: "user", content:
    "This is a new request to recheck a capability previously verified with manual. The earlier snapshot expired. Call manual now before replying; report only what the new lookup establishes." });
});
