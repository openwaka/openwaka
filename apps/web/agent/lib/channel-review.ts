import { hasDiscordReview } from "./discord-external-review";
import { hasSlackReview } from "./slack-external-review";
import type { MemberAuth } from "./tool-support";

export function hasChannelReview(session: { id: string; auth: MemberAuth }, turnId?: string) {
  return session.auth.current?.authenticator === "waka-discord"
    ? hasDiscordReview(session, turnId) : hasSlackReview(session, turnId);
}
