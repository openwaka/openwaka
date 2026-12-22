import type { TeamsHandle } from "eve/channels/teams";
import { claimTeamsRequest, recordTeamsPost, rememberTeamsMessage } from "./teams-history";

// Only a successful reply or task result starts a window. A marker failure
// must not turn an accepted post into a failed delivery.
export async function noteTeamsReply(attrs: Record<string, unknown>, target: TeamsHandle, reply: { id?: string; text: string }) {
  const { orgId, teamsConnectionId: connectionId, teamsFollowId } = attrs;
  if (typeof orgId !== "string" || typeof connectionId !== "string") return;
  const name = target.conversationId.split(";messageid=")[0];
  const root = target.conversationType === "groupChat" ? "" :
    target.conversationType === "channel" ? target.replyToActivityId : undefined;
  if (!name || root == null) return;
  const room = { orgId, connectionId, room: name };
  await recordTeamsPost(room, root)
    .catch(() => console.warn("Could not record Teams follow-up window"));
  // Everyone here saw this reply, so the next person can refer to it.
  if (reply.id) await rememberTeamsMessage({ ...room, thread: root }, { id: reply.id, text: reply.text, timestamp: Date.now(), author: "Waka" })
    .catch(() => console.warn("Could not cache Teams reply context"));
  // Adding @Waka to a message that already got an answer must not answer it twice.
  if (typeof teamsFollowId === "string") await claimTeamsRequest(room, teamsFollowId)
    .catch(() => console.warn("Could not record Teams follow-up request"));
}
