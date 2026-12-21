import { claimTeamRequestRun, finishTeamRequest, webThreadId, type RequestActor } from "@waka/db";
import { reportTeamRequest, recordRequestDecision } from "../../lib/team-request-notices";
import { linkedSlackRecipient } from "./team-request-delivery";
import { requestSlack } from "./slack-webhook";
import { memberAuth } from "./whatsapp-auth";
import { resultSummary } from "./web-scheduled";

type Dispatch = (job: {
  prompt: string; title: string; auth: ReturnType<typeof memberAuth>;
  target: { threadId: string } | { channelId: string; threadTs: string };
}) => Promise<unknown>;

export async function settleRequest(actor: RequestActor, id: string, text: string, failed: boolean) {
  const result = await finishTeamRequest(actor, id, failed ? "Waka could not finish this request."
    : resultSummary(text) || "Completed without a text reply.", failed);
  if (result) {
    recordRequestDecision(result);
    await reportTeamRequest(result);
  }
}

// Browser handoff and the reminder tick race on the same accepted -> running transition.
export async function runTeamRequest(id: string, send: Dispatch, caller?: RequestActor) {
  const job = await claimTeamRequestRun(id, caller);
  if (!job) return false;
  const { actor, recipient, prompt, title } = job;
  const identity = { ...actor, orgId: actor.organizationId };
  try {
    if (recipient.runChannel === "slack_dm") {
      const peer = await linkedSlackRecipient(actor.organizationId, actor.memberId);
      if (!peer) throw new Error("slack_member_unavailable");
      const dm = await requestSlack(peer, "chat.postMessage", {
        channel: peer.slackUserId, text: "Team request · " + title, mrkdwn: false, unfurl_links: false, unfurl_media: false,
      });
      if (!dm.ok || typeof dm.channel !== "string" || !dm.channel.startsWith("D") || typeof dm.ts !== "string") {
        throw new Error("slack_dm_unavailable");
      }
      await send({ title, prompt, target: { channelId: dm.channel, threadTs: dm.ts },
        auth: memberAuth("waka-slack", identity, {
          teamRequestRecipientId: id, slackThreadId: dm.channel + ":" + dm.ts,
          slackTeamId: peer.slackTeamId, slackUserId: peer.slackUserId,
        }) });
    } else {
      const threadId = webThreadId(actor.memberId);
      await send({ title, prompt, target: { threadId },
        auth: memberAuth("waka-web", identity, { webThreadId: threadId, teamRequestRecipientId: id }) });
    }
  } catch {
    // A failed handoff is never replayed, even if the channel's receipt was lost.
    await settleRequest(actor, id, "", true);
  }
  return true;
}
