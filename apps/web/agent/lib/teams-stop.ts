import type { ChannelResolveSession } from "eve/channels";
import type { TeamsMessageActivity } from "eve/channels/teams";

import type { Locale } from "../../lib/locale";
import { removeStoppedRequest, stoppedRequestKey } from "../../lib/stopped-requests";
import { memberLocale } from "./connector-sign-in";
import { notContinuing } from "./credit-notice";
import { requestContinued } from "./stopped-requests";
import { teamsRetryCheck, verifiedTeamsConversation } from "./teams-directory";
import { claimTeamsStop } from "./teams-history";
import { requireMember, type MemberAuth } from "./tool-support";

const stopped = { en: "Stopped.", zh: "已停止。", de: "Gestoppt.", "pt-BR": "Interrompido." };

export function isTeamsStop(activity: Pick<TeamsMessageActivity, "value" | "text" | "attachments">) {
  return !activity.value && activity.text.trim().toLowerCase() === "!stop" &&
    activity.attachments.every(file => file.contentType === "text/html" && !file.name && !file.contentUrl);
}

// The continuation is scoped to an installation, member, Teams identity and
// thread. It cannot address a scheduled occurrence or an external draft.
export async function stopTeamsTurn(activity: TeamsMessageActivity, auth: NonNullable<MemberAuth["current"]>,
  address: string, resolve: ChannelResolveSession, post: (text: string) => Promise<unknown>) {
  const attrs = auth.attributes;
  const { orgId, teamsConnectionId: connectionId, teamsConversationId, userId } = attrs;
  if (typeof orgId !== "string" || typeof connectionId !== "string" || typeof teamsConversationId !== "string" ||
      typeof userId !== "string" || attrs.teamsExternalFingerprint || attrs.scheduledOccurrenceId || attrs.scheduledSegmentId ||
      auth.principalId !== userId || attrs.teamsAddress !== address) return;
  const room = teamsConversationId.split(";messageid=")[0];
  if (!room || !await claimTeamsStop({ orgId, connectionId, room }, activity.from.id, activity.id)) return;
  const session = await resolve(address);
  if (!session) return;
  const allowed = async () => {
    const member = await requireMember({ current: auth }).catch(() => null);
    if (member?.userId !== userId || member.orgId !== orgId) return false;
    const current = await verifiedTeamsConversation(orgId, userId, attrs).catch(() => undefined);
    return !!current && current.serviceUrl === activity.serviceUrl && current.botId === activity.recipient.id &&
      current.tenant === activity.tenantId && current.room === room && current.scope === activity.scope;
  };
  if (!await allowed()) return;
  // What waits for credits goes first, with or without a turn that runs.
  const dropped = await removeStoppedRequest(stoppedRequestKey(session.id, userId))
    .catch(() => (console.warn("Could not clear a request that waited for credits"), null));
  if (dropped) requestContinued(dropped, "dropped", "cancelled");
  const answer = async (texts: Record<Locale, string>) => {
    const text = texts[await memberLocale(userId)];
    if (await allowed()) await teamsRetryCheck.run(allowed, () => post(text));
  };
  const sent = typeof activity.raw.timestamp === "string" ? Date.parse(activity.raw.timestamp) : Date.now();
  let turnId: string | undefined;
  for await (const event of session.stream({ follow: false, signal: AbortSignal.timeout(5000) })) {
    if (event.type === "turn.started") {
      // A delayed command must never cancel a later request.
      turnId = Date.parse(event.meta.at) <= sent ? event.data.turnId : undefined;
    }
    if (event.type === "turn.settled" || event.type === "session.ended") turnId = undefined;
  }
  if (!turnId) {
    if (dropped) await answer(notContinuing);
    return;
  }
  const receipt = await session.cancel({ turnId });
  const result = await receipt.result({ signal: AbortSignal.timeout(15_000) });
  if (result.outcome !== "applied" && result.outcome !== "handled") return;
  await answer(stopped);
}
