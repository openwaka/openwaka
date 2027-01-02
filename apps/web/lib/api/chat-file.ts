import { db, goalShareColumns, readGoalShare, conversationFilePrefix, fileScopePrefix, mayTakeOver, ObjectTooLargeError, sha256Hex, tables } from "@waka/db";
import { and, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";

import { authBaseURL } from "../auth/origin";
import { chatFileLink, chatMediaType } from "@waka/protocol/chat-media";
import { CHAT_UPLOAD_MAX_BYTES } from "@waka/protocol/chat-upload-limits";
import { webReplyPrefix } from "@waka/protocol/web-chat";
import { workspaceBlobStore } from "./blob-runtime";
import { chatUploadUrl } from "./chat-upload";

export function chatFileKey(orgId: string, userId: string, hash: string, filename: string) {
  return fileScopePrefix({ kind: "user", organizationId: orgId, userId }) + `workspace/outputs/shared/${hash}/${filename}`;
}

function chatFileUrl(orgId: string, hash: string, filename: string) {
  return new URL(`/api/orgs/${encodeURIComponent(orgId)}/files/${hash}/${encodeURIComponent(filename)}`, authBaseURL());
}

export async function shareChatFile(orgId: string, userId: string, file: { filename: string; data: Buffer }) {
  const filename = file.filename.replace(/[/\\\p{Cc}]/gu, "_");
  const hash = sha256Hex(file.data);
  await workspaceBlobStore().objects().put(chatFileKey(orgId, userId, hash, filename), file.data);
  return { filename, url: chatFileUrl(orgId, hash, filename).href };
}

export async function shareConversationFile(orgId: string, chatId: string, file: { filename: string; data: Uint8Array }, share?: string, uploaded = false) {
  const filename = file.filename.replace(/[/\\\p{Cc}]/gu, "_");
  const hash = sha256Hex(Buffer.from(file.data));
  const folder = share ? share + (uploaded ? "/uploads/" : "/outputs/") : "";
  await workspaceBlobStore().objects().put(conversationFilePrefix(orgId, chatId) + folder + hash + "/" + filename, file.data);
  const url = chatFileUrl(orgId, hash, filename);
  url.searchParams.set("chat", chatId);
  if (share) url.searchParams.set("share", share);
  return { filename, url: url.href };
}

/** Immutable deliveries, independent of the rolling Chat SDK history. Caller has already checked goal access. */
export async function goalDeliveries(orgId: string, chatId: string, audience: { owner: true } | { share: string }) {
  const root = conversationFilePrefix(orgId, chatId);
  const prefix = "share" in audience ? root + audience.share + "/outputs/" : root;
  const files = [];
  for await (const { key } of workspaceBlobStore().objects().list(prefix)) {
    const [period, folder, hash, filename] = key.slice(root.length).split("/");
    if (!period || !/^[a-f0-9-]{36}$/.test(period) || folder !== "outputs" || !filename || !hash || !/^[a-f0-9]{64}$/.test(hash)) continue;
    const url = chatFileUrl(orgId, hash, filename);
    url.searchParams.set("chat", chatId);
    url.searchParams.set("share", period);
    files.push({ filename, url: url.href });
  }
  return files;
}

/** Copies a file from its owner's folder to where the people of the goal open it. A Doc's PDF opens for the Doc's readers instead. */
export async function copyToConversation(orgId: string, userId: string, chatId: string, url: string) {
  const file = chatFileLink(url, authBaseURL()), hash = new URL(url).pathname.split("/").at(-2)!;
  if (!file) return;
  const { status } = await workspaceBlobStore().objects().copy(chatFileKey(orgId, userId, hash, file.filename),
    conversationFilePrefix(orgId, chatId) + hash + "/" + file.filename);
  if (status !== "copied") throw new Error("The file is " + status);
}

/** Whoever reads the conversation opens its files: the owner, the people they added, the team while the goal is open to it, and an admin who may take it over. */
async function conversationReader(orgId: string, userId: string, chatId: string) {
  const { chat, chatParticipant: grant, member, reminder } = tables;
  const [reader] = await db.select({ ...goalShareColumns, threadId: chat.channelId, ownerId: reminder.createdByUserId, ownerMemberId: chat.threadRootId, since: grant.createdAt }).from(chat)
    .innerJoin(reminder, and(eq(reminder.chatId, chat.id), isNotNull(reminder.capMicros), eq(reminder.organizationId, orgId)))
    .innerJoin(member, and(eq(member.organizationId, orgId), eq(member.userId, userId)))
    .leftJoin(grant, and(eq(grant.chatId, chat.id), eq(grant.memberId, member.id)))
    .where(and(eq(chat.organizationId, orgId), eq(chat.platform, "web"), eq(chat.id, chatId),
      or(and(eq(chat.threadRootId, member.id), eq(reminder.createdByUserId, userId)), isNotNull(grant.memberId), eq(reminder.visibility, "org"), mayTakeOver({ organizationId: orgId, userId }))));
  return reader;
}

/**
 * The key of a file in a shared goal. One from before the goal was shared is still in the owner's folder only, so the
 * conversation must show it. A colleague can make Waka repeat any link, so for them a reply counts only when its turn began
 * before they joined. For someone who only reads along it counts when it answers the owner, and a check's reply, which answers
 * no message, only from before any colleague wrote, because their words can be in it.
 */
export async function conversationFileKey(orgId: string, userId: string, chatId: string, hash: string, filename: string, period?: string | null) {
  const reader = await conversationReader(orgId, userId, chatId);
  if (!reader) return null;
  const share = readGoalShare(reader);
  // A period is a namespace, never a credential. Only the owner can still open an earlier period.
  if (reader.ownerId !== userId && (share === null || (share && period !== share.id))) return null;
  if (period && (share === undefined || !/^[a-f0-9-]{36}$/.test(period))) return null;
  const prefix = conversationFilePrefix(orgId, chatId);
  if (period) {
    const objects = workspaceBlobStore().objects();
    for (const folder of ["outputs", "uploads"]) {
      const key = [prefix + period, folder, hash, filename].join("/");
      if (await objects.head(key)) return key;
    }
    return null;
  }
  const key = prefix + hash + "/" + filename;
  if (await workspaceBlobStore().objects().head(key)) return key;
  if (share !== undefined && reader.ownerId !== userId) return null;
  const { since, ownerId, ownerMemberId } = reader;
  if (!ownerId) return null;
  const { chatStateLists: lists } = tables;
  const rows = await db.select({ value: lists.value }).from(lists).where(and(eq(lists.keyPrefix, "web"),
    eq(lists.listKey, "msg-history:" + reader.threadId), or(isNull(lists.expiresAt), gt(lists.expiresAt, new Date()))));
  const allowed = legacyFileAccess(rows, ownerMemberId, since, ownerId === userId);
  return allowed(chatFileUrl(orgId, hash, filename).pathname) ? chatFileKey(orgId, ownerId, hash, filename) : null;
}

/** The preview and download must agree on which links can reach a file in the owner's folder. */
export function legacyFileAccess(rows: { value: string }[], ownerMemberId: string | null, since: Date | null, owner = false) {
  const messages = rows.map(({ value }) => ({ value, ...JSON.parse(value) as { id: string; author: { isMe: boolean; userId: string }; metadata: { dateSent: string } } }));
  const answered = (reply: typeof messages[number]) => messages.filter(asked => !asked.author.isMe && reply.id.startsWith(webReplyPrefix(asked.id)));
  const sent = ({ metadata }: typeof messages[number]) => new Date(metadata.dateSent).getTime();
  const colleagues = messages.filter(({ author }) => !author.isMe && author.userId !== ownerMemberId);
  const before = since?.getTime() ?? Math.min(...colleagues.map(sent));
  const early = (message: typeof messages[number]) => sent(message) < before;
  return (path: string) => messages.some(message => message.author.isMe && message.value.includes(path + '"') && (since
    ? early(message) || answered(message).some(early)
    : owner || early(message) || answered(message).some(({ author }) => author.userId === ownerMemberId)));
}

/** Whose folder has a file that a person attached in this goal before it was shared. The server records every attachment. */
export async function conversationUploadOwner(orgId: string, userId: string, chatId: string, hash: string, filename: string) {
  const reader = await conversationReader(orgId, userId, chatId);
  if (!reader || (readGoalShare(reader) !== undefined && reader.ownerId !== userId)) return null;
  const shown = await db.execute(sql`SELECT 1 FROM chat_state_cache WHERE key_prefix = 'web' AND cache_key LIKE 'uploads:%'
    AND right(cache_key, ${reader.threadId.length + 1}) = ${":" + reader.threadId} AND (expires_at IS NULL OR expires_at > now())
    AND value::jsonb @> ${JSON.stringify([{ url: chatUploadUrl(orgId, hash, filename) }])}::jsonb`, "objects");
  return shown.length ? reader.ownerId : null;
}

/**
 * A single `bytes=` range as inclusive offsets. null means serve the whole file (a header this route does not
 * understand, or several ranges); "unsatisfiable" means it starts past the end.
 */
export function byteRange(header: string, size: number): [number, number] | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!suffix) return "unsatisfiable";
    return size ? [Math.max(0, size - suffix), size - 1] : "unsatisfiable";
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size) return "unsatisfiable";
  if (end < start) return null;
  return [start, end];
}

/** Headers for a member's private file: raster images and videos are shown in the chat page, everything else downloads. */
function chatFileHeaders(filename: string, attachment = false): Record<string, string> {
  const name = encodeURIComponent(filename).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const media = attachment ? null : chatMediaType(filename);
  return {
    "cache-control": "private, no-store",
    "content-type": media?.contentType ?? "application/octet-stream",
    "content-disposition": `${media ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
    "x-content-type-options": "nosniff",
    ...(media && { "accept-ranges": "bytes" }),
  };
}

/**
 * A member's private file, streamed from object storage. Media answers a single byte range and reads only that range:
 * browsers fetch video in ranges to seek, and Safari plays nothing without them. Null when there is no such file, or
 * when its SHA-256 does not start with `digest`.
 */
export async function memberFileResponse(request: Request, key: string, filename: string, digest?: string, attachment = false): Promise<Response | null> {
  const objects = workspaceBlobStore().objects();
  const headers = chatFileHeaders(filename, attachment);
  const rangeHeader = headers["accept-ranges"] ? request.headers.get("range") : null;
  let checked: string | undefined;
  if (digest) {
    const file = await objects.get(key, request.signal, undefined, CHAT_UPLOAD_MAX_BYTES).catch((error: unknown) => {
      if (error instanceof ObjectTooLargeError) return null;
      throw error;
    });
    if (!file || !sha256Hex(file.bytes).startsWith(digest)) return null;
    checked = file.meta.etag;
  }
  // The size a range was computed for belongs to one version. A file replaced in between is looked up once more.
  for (let attempt = 0; rangeHeader && attempt < 2; attempt++) {
    const meta = await objects.head(key);
    if (!meta) return null;
    const span = byteRange(rangeHeader, meta.size);
    if (span === "unsatisfiable") {
      return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${meta.size}` } });
    }
    if (!span) break;
    const [start, end] = span;
    const file = await objects.openStream(key, request.signal, { range: { start, end }, ifMatch: checked ?? (meta.etag || undefined) });
    if (file) {
      return new Response(file.body, { status: 206, headers: {
        ...headers, "content-range": `bytes ${start}-${end}/${meta.size}`, "content-length": String(end - start + 1),
      } });
    }
    if (attempt === 1) return null;
  }
  const file = await objects.openStream(key, request.signal, { ifMatch: checked });
  if (!file) return null;
  if (file.size !== undefined) headers["content-length"] = String(file.size);
  return new Response(file.body, { headers });
}
