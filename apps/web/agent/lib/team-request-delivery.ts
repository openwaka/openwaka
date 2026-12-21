import { db, claimTeamRequestReminders } from "@waka/db";
import { requestLink, webRequestNotice } from "../../lib/team-request-notices";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { scheduledSlackMember } from "./slack-member";
import { requestSlack } from "./slack-webhook";

export async function linkedSlackRecipient(organizationId: string, memberId: string) {
  const installation = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  if (!installation) return;
  const connection = await slackConnectionForTeam(installation.slackTeamId, true);
  if (connection?.organizationId !== organizationId) return;
  const member = await db.query.member.findFirst({
    where: { id: memberId, organizationId }, with: { user: { columns: { email: true } } },
  });
  if (!member) return;
  const peer = await scheduledSlackMember(connection.botToken, installation.slackTeamId, organizationId, member.user.email,
    undefined, AbortSignal.timeout(4000));
  if (peer?.id === memberId) return { ...connection, slackUserId: peer.slackUserId };
}

export async function deliverRequestNotice(organizationId: string, memberId: string, id: string, requestId: string,
  heading: string, summary: string) {
  try {
    const slack = await linkedSlackRecipient(organizationId, memberId);
    if (slack) {
      const url = requestLink(requestId);
      const result = await requestSlack(slack, "chat.postMessage", {
        channel: slack.slackUserId, text: heading + "\n" + summary + "\n" + url,
        mrkdwn: false, unfurl_links: false, unfurl_media: false,
        blocks: [
          { type: "section", text: { type: "plain_text", text: heading + "\n" + summary } },
          { type: "section", text: { type: "mrkdwn", text: `<${url}|Review request>` } },
        ],
      });
      if (result.ok) return "slack_dm";
    }
  } catch { /* Unavailable Slack installations fall back to the recipient's private web history. */ }
  await webRequestNotice(memberId, id, requestId, heading, summary);
  return "web";
}

export async function remindTeamRequests(now = new Date()) {
  const due = await claimTeamRequestReminders(now);
  await Promise.all(due.map(row => deliverRequestNotice(row.organizationId, row.memberId, "due:" + row.id,
    row.requestId, "Due within 24 hours · " + row.title, row.summary)
    .catch(() => console.warn("Team request reminder delivery failed."))));
}
