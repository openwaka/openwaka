import type { TeamsHandle } from "eve/channels/teams";
import { recordTeamsPost } from "./teams-history";

// Only a successful reply or task result starts a window. A marker failure
// must not turn an accepted post into a failed delivery.
export async function noteTeamsReply(attrs: Record<string, unknown>, target: TeamsHandle) {
  const { orgId, teamsConnectionId: connectionId } = attrs;
  if (typeof orgId !== "string" || typeof connectionId !== "string") return;
  const room = target.conversationId.split(";messageid=")[0];
  const root = target.conversationType === "groupChat" ? "" :
    target.conversationType === "channel" ? target.replyToActivityId : undefined;
  if (!room || root == null) return;
  await recordTeamsPost({ orgId, connectionId, room }, root)
    .catch(() => console.warn("Could not record Teams follow-up window"));
}
