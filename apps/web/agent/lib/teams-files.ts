import { sniffContentType } from "@waka/db";
import type { MessagePart } from "eve/channels";
import { teamsChannel, type TeamsAttachment, type TeamsChannelCredentials, type TeamsMessageActivity } from "eve/channels/teams";

import { cleanUploadName } from "../../lib/api/chat-upload";
import { CHAT_UPLOAD_MAX_FILES, TEAMS_FILES_MAX_BYTES } from "@waka/protocol/chat-upload-limits";
import { teamsFileRequest } from "./teams-file-auth";

const downloadInfo = "application/vnd.microsoft.teams.file.download.info";
const imageTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

function attachmentType(file: TeamsAttachment) {
  return file.contentType.split(";", 1)[0].trim().toLowerCase();
}

export function isTeamsAudio(file: TeamsAttachment) {
  return attachmentType(file).startsWith("audio/");
}

export function isTeamsFile(file: TeamsAttachment) {
  // Teams commonly sends an HTML copy of the message alongside its files.
  const type = attachmentType(file);
  return type === downloadInfo || type.startsWith("image/") || isTeamsAudio(file);
}

export async function readTeamsFile(response: Response, remaining: number) {
  if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > remaining) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return size ? Buffer.concat(chunks, size) : undefined;
      size += value.byteLength;
      if (size > remaining) return;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

// Pasted images and voice notes use the Connector's attachment endpoint and bot token, not
// SharePoint credentials or the image URL in an HTML rendering of the message.
async function inlineMedia(file: TeamsAttachment, credentials: TeamsChannelCredentials, maxBytes: number, signal: AbortSignal) {
  const url = file.contentUrl && URL.parse(file.contentUrl);
  const type = attachmentType(file);
  if (!url || (!isTeamsAudio(file) && type !== "image/*" && !imageTypes.has(type)) || url.origin !== "https://smba.trafficmanager.net" ||
      url.username || url.password || url.hash || !/\/v3\/attachments\/[^/]+\/views\/original$/.test(url.pathname)) return;
  const channel = teamsChannel({
    credentials, files: { enabled: true, uploadPolicy: { maxBytes } },
    api: { fetch: (input, init) => fetch(input, { ...init, signal, redirect: "error" }) },
  });
  const adapter = Reflect.get(channel, "adapter") as { fetchFile(url: string): Promise<{ bytes: Buffer } | null> };
  const result = await adapter.fetchFile(url.href);
  if (result?.bytes.length && (isTeamsAudio(file) || imageTypes.has(sniffContentType(result.bytes)))) return result.bytes;
}

async function download(file: TeamsAttachment, tenant: string, credentials: TeamsChannelCredentials, remaining: number, signal: AbortSignal) {
  if (attachmentType(file) !== downloadInfo) return inlineMedia(file, credentials, remaining, signal);
  const url = file.content?.downloadUrl;
  const fileTenant = file.content?.tenantId ?? tenant;
  if (typeof url !== "string" || typeof fileTenant !== "string") return;
  return readTeamsFile(await teamsFileRequest(url, fileTenant, { method: "GET", signal }), remaining);
}

// Only admitted activities reach this function. Never put raw
// attachment descriptors, temporary file URLs or transport errors in a session.
export async function teamsMessageContent(activity: TeamsMessageActivity, credentials: TeamsChannelCredentials) {
  if (!activity.tenantId || activity.scope !== activity.conversation.conversationType) return activity.text;
  const personal = activity.scope === "personal" && !activity.conversation.isGroup;
  const mentioned = activity.isBotMentioned && (activity.scope === "channel" || activity.scope === "groupChat");
  if (!personal && !mentioned) return activity.text;
  const files = activity.attachments.filter(personal ? isTeamsFile : isTeamsAudio);
  if (!files.length) return activity.text;
  const parts: MessagePart[] = activity.text ? [{ type: "text", text: activity.text }] : [];
  const signal = AbortSignal.timeout(30_000);
  let remaining = TEAMS_FILES_MAX_BYTES;
  let received = 0;
  for (const [index, file] of files.slice(0, CHAT_UPLOAD_MAX_FILES).entries()) {
    if (signal.aborted || !remaining) break;
    const data = await download(file, activity.tenantId, credentials, remaining, signal).catch(() => undefined);
    if (!data || data.length > remaining) continue;
    remaining -= data.length;
    const mediaType = isTeamsAudio(file) ? attachmentType(file) : sniffContentType(data);
    const extension = mediaType.startsWith("image/") ? "." + mediaType.slice(6) : "";
    const filename = cleanUploadName(file.name || "attachment-" + (index + 1) + extension);
    parts.push({ type: "file", data, mediaType, filename });
    received++;
  }
  if (received < files.length) parts.push({
    type: "text",
    text: files.every(isTeamsAudio)
      ? "[Voice note unavailable. Say you couldn't hear it clearly and ask the sender to say it again or type it. Do not guess.]"
      : `[Teams delivered ${received} of ${files.length} files. Only use the files present. Tell the sender about the missing files and ask them to resend or upload in web chat. Limit: 10 files and 25 MiB total.]`,
  });
  return parts;
}
