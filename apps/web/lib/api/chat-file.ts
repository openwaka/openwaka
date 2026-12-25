import { db, fileScopePrefix, mayTakeOver, sha256Hex, tables } from "@waka/db";
import { and, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";

import { authBaseURL } from "../auth/origin";
import { chatFileLink, chatMediaType } from "../chat-media";
import { webReplyPrefix } from "../web-chat";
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

// Immutable copies outside both sandbox mounts. Never grant access to an uploader's folder.
export function conversationFilePrefix(orgId: string, chatId: string) {
  return `${orgId}/chat-files/${chatId}/`;
}

export async function shareConversationFile(orgId: string, chatId: string, file: { filename: string; data: Uint8Array }) {
  const filename = file.filename.replace(/[/\\\p{Cc}]/gu, "_");
  const hash = sha256Hex(Buffer.from(file.data));
  await workspaceBlobStore().objects().put(conversationFilePrefix(orgId, chatId) + hash + "/" + filename, file.data);
  const url = chatFileUrl(orgId, hash, filename);
  url.searchParams.set("chat", chatId);
  return { filename, url: url.href };
}

/** Copies a file from its owner's folder to where the people of the goal open it. A Doc's PDF opens for the Doc's readers instead. */
export async function copyToConversation(orgId: string, userId: string, chatId: string, url: string) {
  const file = chatFileLink(url, authBaseURL()), hash = new URL(url).pathname.split("/").at(-2)!;
  if (!file) return;
  const { status } = await workspaceBlobStore().objects().copy(chatFileKey(orgId, userId, hash, file.filename),
    conversationFilePrefix(orgId, chatId) + hash + "/" + file.filename);
  if (status !== "copied") throw new Error("The file is " + status);
}

/** Team visibility never grants file access. The owner keeps access after removing the last person. An admin gets it with the right to take the goal over. */
async function conversationReader(orgId: string, userId: string, chatId: string) {
  const { chat, chatParticipant: grant, member, reminder } = tables;
  const [reader] = await db.select({ threadId: chat.channelId, ownerId: reminder.createdByUserId, since: grant.createdAt }).from(chat)
    .innerJoin(reminder, and(eq(reminder.chatId, chat.id), isNotNull(reminder.capMicros), eq(reminder.organizationId, orgId)))
    .innerJoin(member, and(eq(member.organizationId, orgId), eq(member.userId, userId)))
    .leftJoin(grant, and(eq(grant.chatId, chat.id), eq(grant.memberId, member.id)))
    .where(and(eq(chat.organizationId, orgId), eq(chat.platform, "web"), eq(chat.id, chatId),
      or(and(eq(chat.threadRootId, member.id), eq(reminder.createdByUserId, userId)), isNotNull(grant.memberId), mayTakeOver({ organizationId: orgId, userId }))));
  return reader;
}

/**
 * The key of a file in a shared goal. One from before the goal was shared is still in the owner's folder only, so the
 * conversation must show it. A colleague can make Waka repeat any link, so a reply counts only when its turn began before
 * they joined.
 */
export async function conversationFileKey(orgId: string, userId: string, chatId: string, hash: string, filename: string) {
  const reader = await conversationReader(orgId, userId, chatId);
  if (!reader) return null;
  const key = conversationFilePrefix(orgId, chatId) + hash + "/" + filename;
  if (await workspaceBlobStore().objects().head(key)) return key;
  if (!reader.ownerId) return null;
  const { chatStateLists: lists } = tables;
  const rows = await db.select({ value: lists.value }).from(lists).where(and(eq(lists.keyPrefix, "web"),
    eq(lists.listKey, "msg-history:" + reader.threadId), or(isNull(lists.expiresAt), gt(lists.expiresAt, new Date()))));
  const messages = rows.map(({ value }) => ({ value, ...JSON.parse(value) as { id: string; author: { isMe: boolean }; metadata: { dateSent: string } } }));
  const early = messages.filter(({ metadata }) => !reader.since || new Date(metadata.dateSent) < reader.since);
  const link = chatFileUrl(orgId, hash, filename).pathname + '"';
  return messages.some(message => message.author.isMe && message.value.includes(link) &&
    (early.includes(message) || early.some(asked => !asked.author.isMe && message.id.startsWith(webReplyPrefix(asked.id)))))
    ? chatFileKey(orgId, reader.ownerId, hash, filename) : null;
}

/** Whose folder has a file that a person attached in this goal before it was shared. The server records every attachment. */
export async function conversationUploadOwner(orgId: string, userId: string, chatId: string, hash: string, filename: string) {
  const reader = await conversationReader(orgId, userId, chatId);
  if (!reader) return null;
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
export function chatFileHeaders(filename: string): Record<string, string> {
  const name = encodeURIComponent(filename).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const media = chatMediaType(filename);
  return {
    "cache-control": "private, no-store",
    "content-type": media?.contentType ?? "application/octet-stream",
    "content-disposition": `${media ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
    "x-content-type-options": "nosniff",
    ...(media && { "accept-ranges": "bytes" }),
  };
}

/**
 * A whole file held in memory, answering a single byte range for media. Browsers fetch video in ranges to seek, and
 * Safari plays nothing without them. Chat files are at most 25 MB.
 */
export function chatFileResponse(request: Request, bytes: Uint8Array, filename: string) {
  const headers = chatFileHeaders(filename);
  const size = bytes.byteLength;
  const range = headers["accept-ranges"] && request.headers.get("range");
  const span = range ? byteRange(range, size) : null;
  if (span === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  if (span) {
    const [start, end] = span;
    return new Response(bytes.slice(start, end + 1), { status: 206, headers: {
      ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1),
    } });
  }
  return new Response(bytes.slice(), { headers: { ...headers, "content-length": String(size) } });
}
