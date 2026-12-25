import { imageSize } from "@fumari/image-size";
import { sniffContentType } from "@waka/db";
import { teamsChannel, type TeamsAttachment } from "eve/channels/teams";

import { logEvent } from "../../lib/event-log";
import { readTeamsSettings } from "../../lib/teams-config";
import { requestTeamsConsent } from "./teams-consent";
import { teamsHandle, teamsRetryCheck, verifiedTeamsConversation } from "./teams-directory";
import { teamsDownloadCard } from "./teams-download";
import { connectorFetch } from "./teams-messaging";
import { patientTeamsCheck } from "./teams-channel-members";
import { scheduledTeamsPrincipal, teamsDestination, teamsRun, markTeamsDeliveryUnknown } from "./teams-scheduled";
import { requireMember, type MemberAuth } from "./tool-support";

type File = { filename: string; data: Buffer };

const INLINE_BYTES = 1024 * 1024;
const INLINE_SIDE = 1024;
/** Decoding holds every pixel in memory. A larger picture is delivered as a file only. */
const PREVIEW_PIXELS = 50_000_000;

function attachment(name: string, type: string, data: Buffer): TeamsAttachment {
  return { name, contentType: type, contentUrl: "data:" + type + ";base64," + data.toString("base64") };
}

function rasterImage(data: Buffer) {
  const type = sniffContentType(data);
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type)) return;
  const size = imageSize(data);
  if (!size || size.mime !== type || size.width < 1 || size.height < 1) return;
  return { ...size, type };
}

export function inlineTeamsImage({ filename, data }: File): TeamsAttachment | undefined {
  if (data.length > INLINE_BYTES) return;
  const image = rasterImage(data);
  if (!image || image.width > INLINE_SIDE || image.height > INLINE_SIDE) return;
  return attachment(filename, image.type, data);
}

/** A smaller copy of an image Teams cannot show in the chat. Animations become their first frame. */
export async function previewTeamsImage({ filename, data }: File): Promise<TeamsAttachment | undefined> {
  const image = rasterImage(data);
  if (!image || image.width * image.height > PREVIEW_PIXELS) return;
  try {
    const { default: sharp } = await import("sharp");
    const resized = sharp(data, { limitInputPixels: PREVIEW_PIXELS }).autoOrient()
      .resize(INLINE_SIDE, INLINE_SIDE, { fit: "inside", withoutEnlargement: true });
    const name = filename.replace(/\.[^.]*$/, "") || "image";
    // PNG keeps text in screenshots sharp. A photo is smaller as JPEG.
    if (image.type !== "image/jpeg") {
      const png = await resized.clone().png().toBuffer();
      if (png.length <= INLINE_BYTES) return attachment(name + ".png", "image/png", png);
    }
    const jpeg = await resized.flatten({ background: "#fff" }).jpeg({ quality: 80 }).toBuffer();
    return jpeg.length <= INLINE_BYTES ? attachment(name + ".jpg", "image/jpeg", jpeg) : undefined;
  } catch (error) {
    // The original can still be delivered as a file.
    console.warn("[teams] image preview failed", error instanceof Error ? error.name : "unknown");
    return;
  }
}

export async function deliverTeamsFile(auth: MemberAuth, file: File, signal: AbortSignal) {
  const principal = auth.current;
  const settings = readTeamsSettings();
  if (!settings || principal?.authenticator !== "waka-teams") throw new Error("Teams is unavailable.");
  const attrs = principal.attributes;
  const destination = teamsDestination(attrs);
  if (!destination || attrs.teamsExternalFingerprint !== undefined) throw new Error("A verified Teams destination is required.");
  const scheduled = scheduledTeamsPrincipal(principal);
  async function recipient() {
    signal.throwIfAborted();
    if (scheduled) return (await patientTeamsCheck(() => teamsRun(principal, signal), signal)).value;
    const { orgId, userId, memberId } = await requireMember(auth);
    if (!userId || !memberId) return;
    const room = await verifiedTeamsConversation(orgId, userId, attrs, signal);
    if (room) return { ...room, userId, memberId };
  }
  const target = await recipient();
  if (!target) throw new Error("The Teams conversation is unavailable.");
  const allowed = async () => {
    const room = await recipient().catch(() => undefined);
    return !signal.aborted && room?.serviceUrl === target.serviceUrl && room.botId === target.botId &&
      room.installation === target.installation && room.scope === target.scope && room.room === target.room &&
      room.tenant === target.tenant && room.userId === target.userId && room.memberId === target.memberId &&
      teamsDestination(attrs)?.channelId === destination.channelId;
  };
  const post = async (item: TeamsAttachment) => {
    const channel = teamsChannel({
      credentials: { appId: settings.appId, appPassword: settings.appPassword, tenantId: settings.connectorTenant },
      api: { fetch: (url, options) => connectorFetch(url, { ...options, signal }) },
    });
    const handle = teamsHandle(channel, {
      serviceUrl: target.serviceUrl, bot: { id: target.botId }, tenantId: target.tenant,
      conversationType: target.scope, conversationId: destination.fields.teamsConversationId, replyToActivityId: destination.fields.teamsReplyToId || null,
    });
    if (!await allowed()) throw new Error("Teams delivery is no longer authorized.");
    try {
      const { id } = await teamsRetryCheck.run(allowed, () => handle.sendActivity({ attachments: [item] }));
      if (!id) throw new Error("Missing Teams receipt");
    } catch (error) {
      if (scheduled && typeof attrs.scheduledSegmentId === "string") await markTeamsDeliveryUnknown(attrs.scheduledSegmentId);
      throw error;
    }
  };
  // The consent callback uses a member-bound ticket even when an org task owns the turn.
  const { userId, memberId } = target;
  const orgId = String(attrs.orgId);
  const owner = { ...destination.fields, teamsServiceUrl: target.serviceUrl, orgId, userId, memberId };
  const input = { orgId, userId, attrs: owner, file, signal };
  const image = inlineTeamsImage(file);
  if (image) {
    await post(image);
    return "Posted inline image: " + file.filename;
  }
  let preview = await previewTeamsImage(file);
  if (preview) {
    try { await post(preview); }
    catch (error) {
      // A scheduled run stops at the first message Teams does not confirm.
      if (scheduled || signal.aborted) throw error;
      // The original still follows. Do not claim that the preview was shown.
      preview = undefined;
    }
  }
  try {
    if (target.scope === "personal") {
      await requestTeamsConsent({ ...input, post });
      return (preview ? "Posted a smaller preview of the image and a consent request for the original. The original has not been uploaded yet: "
        : "Sent a consent request. The file has not been uploaded yet: ") + file.filename;
    }
    await post(await teamsDownloadCard(input));
    return (preview ? "Posted a smaller preview of the image and a protected download card for the original: "
      : "Posted a protected download card: ") + file.filename;
  } catch (error) {
    if (!preview || signal.aborted) throw error;
    // The tool call succeeds because the preview is in the chat, so this is the only record of the failure.
    logEvent("channel.send_failed", { platform: "teams", reason: "file_original_unconfirmed" }, "ERROR");
    return "Posted a smaller preview of the image. The original was not confirmed as delivered: " + file.filename;
  }
}
