import { db } from "@waka/db";
import { z } from "zod";

import { readTeamsSettings, teamsEnabled, teamsExternalEnabled } from "../../lib/teams-config";
import { teamsVerificationDeadline } from "./teams-channel-members";
import { installedTeamsHandle, validService } from "./teams-directory";
import { markTeamsShared, teamsSharedChannel } from "./teams-history";
import { teamsExternalFingerprint } from "./teams-member";

const id = z.string().min(1);
const actor = z.object({
  orgId: id, userId: id, memberId: id, teamsTenantId: id, teamsConnectionId: id,
  teamsConversationType: z.enum(["channel", "groupChat"]), teamsConversationId: id,
  teamsUserId: id, teamsAadObjectId: id, teamsReplyToId: id, teamsExternalFingerprint: id,
  scheduledOccurrenceId: z.never().optional(), scheduledSegmentId: z.never().optional(),
});

// Called only for authenticated Teams activities. A share event can arrive in
// the team's general conversation rather than the channel being shared.
export async function rememberSharedChannel(raw: unknown) {
  if (!teamsSharedChannel(raw)) return;
  const event = z.object({
    channelId: z.literal("msteams"), serviceUrl: id, recipient: z.object({ id }),
    conversation: z.object({ id, tenantId: id.optional() }),
    channelData: z.object({ tenant: z.object({ id }), channel: z.object({ id: id.optional() }).optional() }),
  }).safeParse(raw).data;
  if (!event || !validService(event.serviceUrl)) return;
  const tenant = event.channelData.tenant.id;
  if (event.conversation.tenantId && event.conversation.tenantId !== tenant) return;
  const link = await db.query.teamsConnection.findFirst({
    where: { teamsTenantId: tenant }, columns: { id: true, organizationId: true, botId: true },
  });
  if (!link || (link.botId && link.botId !== event.recipient.id) || !await teamsEnabled(link.organizationId)) return;
  const room = (event.channelData.channel?.id ?? event.conversation.id).split(";messageid=")[0];
  if (room) await markTeamsShared({ orgId: link.organizationId, connectionId: link.id, room });
}

// A private decision only authorizes the exact audience that was previewed.
// Rebuild the target from the current installation, never from a card payload.
export async function externalRoom(attrs: Record<string, unknown>, signal?: AbortSignal) {
  const a = actor.safeParse(attrs).data;
  const settings = readTeamsSettings();
  if (!a || !settings || signal?.aborted) return;
  const { orgId, teamsTenantId: tenant, teamsConversationType: scope, teamsConnectionId: installation } = a;
  const deadline = teamsVerificationDeadline(scope, signal);
  const [room, anchor, extra] = a.teamsConversationId.split(";messageid=");
  if (!room || extra !== undefined || (anchor !== undefined && (scope !== "channel" || anchor !== a.teamsReplyToId))) return;
  const [enabled, external, link, member] = await Promise.all([
    teamsEnabled(orgId), teamsExternalEnabled(orgId),
    db.query.teamsConnection.findFirst({
      where: { id: installation, teamsTenantId: tenant, organizationId: orgId }, columns: { serviceUrl: true, botId: true },
    }),
    db.query.member.findFirst({
      where: { id: a.memberId, organizationId: orgId, userId: a.userId }, columns: { id: true },
    }),
  ]);
  const serviceUrl = attrs.teamsServiceUrl ?? link?.serviceUrl;
  if (!member || !enabled || !external || !link?.botId || !validService(serviceUrl)) return;
  const { botId } = link;
  const from = { id: a.teamsUserId, aadObjectId: a.teamsAadObjectId };
  const handle = installedTeamsHandle(settings, {
    tenantId: tenant, conversationId: room, conversationType: scope, bot: { id: botId }, serviceUrl, triggeringUser: from,
  }, deadline);
  const fingerprint = await teamsExternalFingerprint(handle, room, tenant, botId, from, installation, orgId, a.userId, deadline);
  if (!deadline.aborted && fingerprint === a.teamsExternalFingerprint) return { room, botId, serviceUrl, tenant, scope, fingerprint };
}
