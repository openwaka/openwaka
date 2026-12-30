import { randomUUID } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret, sha256Hex, tables } from "@waka/db";
import { and, eq, gt, lte } from "drizzle-orm";
import type { TeamsAttachment, TeamsContext, TeamsInvokeActivity } from "eve/channels/teams";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { chatFileKey, shareChatFile } from "../../lib/api/chat-file";
import { cleanUploadName } from "../../lib/api/chat-upload";
import { TEAMS_FILES_MAX_BYTES } from "@waka/protocol/chat-upload-limits";
import { logEvent } from "../../lib/event-log";
import { memberLocale } from "./connector-sign-in";
import { teamsEnabled } from "../../lib/teams-config";
import { teamsRetryCheck, validService } from "./teams-directory";
import { teamsFileRequest } from "./teams-file-auth";
import { currentTeamsSender, noteExpiredCard } from "./teams-member";

const owner = z.object({
  orgId: z.string().min(1), userId: z.string().min(1), memberId: z.string().min(1), teamsConnectionId: z.string().min(1),
  teamsUserId: z.string().min(1), teamsAadObjectId: z.string().min(1), teamsTenantId: z.string().min(1),
  teamsConversationId: z.string().min(1), teamsConversationType: z.literal("personal"),
});
const ticket = z.object({
  owner, botId: z.string(), hash: z.string(), filename: z.string(), size: z.number().int().positive(),
});
const consent = z.object({ action: z.enum(["accept", "decline"]), context: z.object({ fileId: z.uuid() }) });
const upload = z.object({
  uploadUrl: z.string(), contentUrl: z.url(), uniqueId: z.string().min(1), fileType: z.string(),
  tenantId: z.uuid().optional(), name: z.string().optional(),
});
const uploadFailure = {
  en: "I couldn’t confirm that the file was delivered. Please check OneDrive before asking me to send it again.",
  zh: "我无法确认文件是否已送达。请先查看 OneDrive，如果没找到，再让我重新发送。",
  "pt-BR": "Não consegui confirmar a entrega do arquivo. Confira o OneDrive antes de me pedir para enviá-lo novamente.",
  de: "Ich konnte die Zustellung der Datei nicht bestätigen. Bitte schau zuerst in OneDrive nach, bevor du mich bittest, sie erneut zu senden.",
};
const cache = tables.chatStateCache;
const prefix = "openwaka:teams-file-consent";
const key = (fileId: string) => and(eq(cache.keyPrefix, prefix), eq(cache.cacheKey, fileId));

async function current(id: z.infer<typeof owner>) {
  if (!await teamsEnabled(id.orgId)) return;
  const [member, link] = await Promise.all([
    db.query.member.findFirst({ where: { id: id.memberId, organizationId: id.orgId, userId: id.userId }, columns: { id: true } }),
    db.query.teamsConnection.findFirst({ where: {
      id: id.teamsConnectionId, organizationId: id.orgId, teamsTenantId: id.teamsTenantId,
    }, columns: { botId: true, serviceUrl: true } }),
  ]);
  if (member && link?.botId && link.serviceUrl && validService(link.serviceUrl)) return link;
}

export async function requestTeamsConsent(input: {
  orgId: string; userId: string; attrs: Record<string, unknown>; file: { filename: string; data: Buffer };
  signal: AbortSignal; post: (attachment: TeamsAttachment) => Promise<void>;
}) {
  const { orgId, userId, attrs, file, signal, post } = input;
  signal.throwIfAborted();
  if (!process.env.TEAMS_FILE_CERTIFICATE?.trim() || !process.env.TEAMS_FILE_PRIVATE_KEY?.trim()) {
    logEvent("channel.send_failed", { platform: "teams", reason: "file_credential_missing" }, "ERROR");
    throw new Error("Teams file credential unavailable");
  }
  const id = owner.safeParse(attrs).data;
  if (!id || id.orgId !== orgId || id.userId !== userId || attrs.scheduledOccurrenceId || attrs.scheduledSegmentId ||
      !file.data.length || file.data.length > TEAMS_FILES_MAX_BYTES) throw new Error("Teams file consent unavailable");
  const link = await current(id);
  if (!link) throw new Error("Teams file consent unavailable");

  // Stage the member's ordinary content-addressed web copy. Verify its digest on
  // acceptance because the member can also edit files in their workspace.
  const { filename } = await shareChatFile(orgId, userId, { filename: cleanUploadName(file.filename), data: file.data });
  const item = { owner: id, botId: link.botId, filename, size: file.data.length, hash: sha256Hex(file.data) };
  const fileId = randomUUID();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60_000);
  await db.delete(cache).where(and(eq(cache.keyPrefix, prefix), lte(cache.expiresAt, new Date())));
  await db.insert(cache).values({ keyPrefix: prefix, cacheKey: fileId, value: sealChannelSecret(JSON.stringify(item)), expiresAt });
  try {
    signal.throwIfAborted();
    await post({
      contentType: "application/vnd.microsoft.teams.card.file.consent", name: filename,
      content: { description: filename, sizeInBytes: item.size, acceptContext: { fileId }, declineContext: { fileId } },
    });
  } catch (error) {
    await db.delete(cache).where(key(fileId));
    throw error;
  }
}

// Called only by the signed invoke hook. Invalid callbacks have no user-visible
// effects, including for someone who copied the card. A spent card says so.
export async function handleTeamsConsent(activity: TeamsInvokeActivity, ctx: TeamsContext) {
  if (activity.name !== "fileConsent/invoke" || activity.scope !== "personal" ||
      activity.conversation.conversationType !== "personal" || activity.conversation.isGroup ||
      !activity.id || activity.raw.channelId !== "msteams" || !activity.tenantId ||
      (activity.conversation.tenantId && activity.conversation.tenantId !== activity.tenantId) ||
      activity.from.id === activity.recipient.id || activity.from.role?.toLowerCase() === "bot") return;
  const value = consent.safeParse(activity.value).data;
  if (!value) return;
  const { fileId } = value.context;
  const live = () => and(key(fileId), gt(cache.expiresAt, new Date()));
  const [row] = await db.select({ value: cache.value }).from(cache).where(live());
  if (!row) return noteExpiredCard(activity, ctx.teams);
  const item = ticket.parse(JSON.parse(openChannelSecret(row.value)));
  const id = item.owner;
  if (activity.tenantId !== id.teamsTenantId || activity.conversation.id !== id.teamsConversationId ||
      activity.from.id !== id.teamsUserId || activity.from.aadObjectId !== id.teamsAadObjectId ||
      activity.recipient.id !== item.botId || !validService(activity.serviceUrl) || ctx.teams.serviceUrl !== activity.serviceUrl) return;
  const allowed = async () => {
    if (!await currentTeamsSender(activity, ctx.teams, id).catch(() => false)) return false;
    const link = await current(id);
    return link?.botId === item.botId;
  };
  if (!await allowed()) return;
  const [claimed] = await db.delete(cache).where(live()).returning({ key: cache.cacheKey });
  if (!claimed || value.action === "decline") return;

  let preview: TeamsAttachment;
  try {
    const info = upload.safeParse(activity.value?.uploadInfo).data;
    if (!info) throw new Error("Invalid Teams upload information");
    const contentUrl = new URL(info.contentUrl);
    if (contentUrl.protocol !== "https:" || !contentUrl.hostname.endsWith(".sharepoint.com") || contentUrl.username ||
        contentUrl.password || contentUrl.port || contentUrl.search || contentUrl.hash || info.contentUrl === info.uploadUrl) {
      throw new Error("Invalid Teams stored file URL");
    }
    const signal = AbortSignal.timeout(30_000);
    const stored = await workspaceBlobStore().objects().get(chatFileKey(id.orgId, id.userId, item.hash, item.filename), signal, undefined, item.size);
    if (!stored || stored.bytes.length !== item.size || sha256Hex(stored.bytes) !== item.hash) throw new Error("Teams file copy unavailable");
    if (!await allowed()) return;
    const response = await teamsFileRequest(info.uploadUrl, info.tenantId ?? id.teamsTenantId, {
      method: "PUT", signal, body: stored.bytes, headers: {
        "content-type": "application/octet-stream", "content-length": String(item.size),
        "content-range": `bytes 0-${item.size - 1}/${item.size}`,
      },
    });
    await response.body?.cancel();
    if (response.status !== 200 && response.status !== 201) throw new Error("Teams file upload failed");
    preview = {
      contentType: "application/vnd.microsoft.teams.card.file.info", contentUrl: info.contentUrl,
      name: info.name ? cleanUploadName(info.name) : item.filename, content: { uniqueId: info.uniqueId, fileType: info.fileType },
    };
  } catch {
    logEvent("channel.send_failed", { platform: "teams", reason: "file_upload_unconfirmed" }, "ERROR");
    const text = uploadFailure[await memberLocale(id.userId)];
    if (await allowed()) await teamsRetryCheck.run(allowed, () => ctx.teams.sendActivity({ text, textFormat: "plain" }));
    return;
  }
  if (await allowed()) await teamsRetryCheck.run(allowed, () => ctx.teams.sendActivity({ attachments: [preview] }));
}
