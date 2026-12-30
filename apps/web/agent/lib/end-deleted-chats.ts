import { endQueuedSessions } from "@waka/db";
import { sessions } from "eve/server";
import { SessionNotActiveError } from "eve/sessions";

/** Ends the sessions behind private chats that were deleted with an account or a team. */
export const endDeletedChats = () => endQueuedSessions(async (sessionId) => {
  try {
    await sessions.end(sessionId, { reason: "The chat was deleted." });
  } catch (error) {
    if (!SessionNotActiveError.is(error)) throw error;
  }
});
