import { imageSize } from "@fumari/image-size";
import { sniffContentType } from "@waka/db";
import { teamsChannel, type TeamsAttachment } from "eve/channels/teams";

import { readTeamsSettings } from "../../lib/teams-config";
import { requestTeamsConsent } from "./teams-consent";
import { teamsHandle, teamsRetryCheck, verifiedTeamsConversation } from "./teams-directory";
import { teamsDownloadCard } from "./teams-download";
import { connectorFetch } from "./teams-messaging";
import { teamsDestination } from "./teams-scheduled";
import { requireMember, type MemberAuth } from "./tool-support";

type File = { filename: string; data: Buffer };

export function inlineTeamsImage({ filename, data }: File): TeamsAttachment | undefined {
  if (data.length > 1024 * 1024) return;
  const type = sniffContentType(data);
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type)) return;
  const size = imageSize(data);
  if (!size || size.mime !== type || size.width < 1 || size.height < 1 || size.width > 1024 || size.height > 1024) return;
  return { name: filename, contentType: type, contentUrl: "data:" + type + ";base64," + data.toString("base64") };
}

export async function deliverTeamsFile(auth: MemberAuth, file: File, signal: AbortSignal) {
  const principal = auth.current;
  const settings = readTeamsSettings();
  if (!settings || principal?.authenticator !== "waka-teams") throw new Error("Teams is unavailable.");
  const attrs = principal.attributes;
  const destination = teamsDestination(attrs);
  if (!destination || attrs.scheduledOccurrenceId || attrs.scheduledSegmentId) throw new Error("An interactive Teams chat is required.");
  const { orgId, userId } = await requireMember(auth);
  if (!userId) throw new Error("No Teams recipient.");
  const target = await verifiedTeamsConversation(orgId, userId, attrs, signal);
  if (!target) throw new Error("The Teams conversation is unavailable.");
  const allowed = async () => {
    if (signal.aborted) return false;
    const member = await requireMember(auth).catch(() => null);
    if (member?.userId !== userId || member.orgId !== orgId) return false;
    const room = await verifiedTeamsConversation(orgId, userId, attrs, signal);
    return !signal.aborted && room?.serviceUrl === target.serviceUrl && room.botId === target.botId &&
      room.installation === target.installation && room.scope === target.scope && room.room === target.room;
  };
  const post = async (attachment: TeamsAttachment) => {
    const channel = teamsChannel({
      credentials: { appId: settings.appId, appPassword: settings.appPassword, tenantId: settings.connectorTenant },
      api: { fetch: (url, options) => connectorFetch(url, { ...options, signal }) },
    });
    const handle = teamsHandle(channel, {
      serviceUrl: target.serviceUrl, bot: { id: target.botId }, tenantId: target.tenant,
      conversationType: target.scope, conversationId: destination.fields.teamsConversationId, replyToActivityId: destination.fields.teamsReplyToId || null,
    });
    if (!await allowed()) throw new Error("Teams delivery is no longer authorized.");
    await teamsRetryCheck.run(allowed, () => handle.sendActivity({ attachments: [attachment] }));
  };
  const input = { orgId, userId, attrs, file, signal };
  const image = inlineTeamsImage(file);
  if (image) {
    await post(image);
    return "Posted inline image: " + file.filename;
  }
  if (target.scope === "personal") {
    await requestTeamsConsent({ ...input, post });
    return "Sent a consent request. The file has not been uploaded yet: " + file.filename;
  }
  await post(await teamsDownloadCard(input));
  return "Posted a protected download card: " + file.filename;
}
