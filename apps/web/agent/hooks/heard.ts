import { defineHook, type HookContext } from "eve/hooks";

import { heardState, listen, type HeardEvent } from "../lib/heard";

const hear = (event: HeardEvent, { now, view }: HookContext) => heardState.update(heard => listen(heard, event, now.toISOString(), view));

export default defineHook({ events: {
  "session.started": hear, "turn.started": hear, "delivery.consumed": hear, "response.submitted": hear, "interaction.settled": hear, "turn.settled": hear,
} });
