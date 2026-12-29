import type { MessagePart } from "eve/channels";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { conversationFileKey, shareConversationFile } from "../../lib/api/chat-file";
import { chatUploadUrl, headChatUpload, parseChatUploadUrl, readChatUpload } from "../../lib/api/chat-upload";
import { authBaseURL } from "../../lib/auth/origin";
import { chatFileLink } from "@waka/protocol/chat-media";
import { CHAT_UPLOAD_MAX_BYTES, CHAT_UPLOAD_MAX_FILES } from "@waka/protocol/chat-upload-limits";

/** A file a web chat message carries, as the page shows it. */
export type WebUpload = { url: string; filename: string; mediaType: string };

type Ref = WebUpload & { hash: string };

/**
 * The files a web chat message refers to: AI SDK file parts whose URL is one of this team's upload links
 * (lib/api/chat-upload.ts). The bytes never travel in the chat request; the page uploads them first.
 */
export function webUploadRefs(raw: unknown, orgId: string): Ref[] {
  const parts = (raw as { parts?: unknown } | null)?.parts;
  if (!Array.isArray(parts)) return [];
  const refs = new Map<string, Ref>();
  for (const part of parts) {
    const file = part as { type?: unknown; url?: unknown; mediaType?: unknown };
    if (file?.type !== "file" || typeof file.url !== "string") continue;
    const parsed = parseChatUploadUrl(file.url);
    if (!parsed || parsed.orgId !== orgId) continue;
    // Rebuilt from its parts, so what history keeps and the page renders is always this team's own link.
    const url = chatUploadUrl(parsed.orgId, parsed.hash, parsed.filename);
    if (!refs.has(url)) {
      refs.set(url, { url, filename: parsed.filename, hash: parsed.hash, mediaType: typeof file.mediaType === "string" ? file.mediaType : "" });
    }
    if (refs.size === CHAT_UPLOAD_MAX_FILES) break;
  }
  return [...refs.values()];
}

/** A larger file is not sent as bytes: a message with ten of them would hold up to 1 GB, and the model is never shown them. */
const FILE_PART_MAX_BYTES = 25 * 1024 * 1024;
const UPLOAD_REF = "waka-upload:";

/**
 * The message Eve receives for web chat text and attached files. Each file is read from the member's own workspace
 * inbox (another member's link finds nothing there) and sent as a file part, so Eve stages it and shows images and
 * PDFs to the model as for a chat-app attachment. A note tells the model where each file is kept. For a file over
 * FILE_PART_MAX_BYTES the note is enough on Vercel, where the sandbox mounts the workspace. The Docker sandbox does
 * not, so there Eve gets a reference and fetches the file into the sandbox (fetchWebUpload). In a shared goal the
 * sandbox never has the sender's inbox, so the reference names the conversation's copy.
 */
export async function webUploadContent(
  text: string, refs: Ref[], member: { orgId: string; userId: string }, sharedChatId?: string, mounted = Boolean(process.env.VERCEL),
) {
  const parts: MessagePart[] = text ? [{ type: "text", text }] : [];
  const shown: WebUpload[] = [];
  const notes: string[] = [];
  // Only verified uploads from this delivery. Never infer paths from text supplied in chat.
  const recordings: string[] = [];
  for (const ref of refs) {
    const saved = await headChatUpload(member.orgId, member.userId, ref.hash, ref.filename);
    const large = saved !== null && saved.size > FILE_PART_MAX_BYTES;
    const file = large && !sharedChatId ? saved
      : saved && await readChatUpload(member.orgId, member.userId, ref.hash, ref.filename, large ? CHAT_UPLOAD_MAX_BYTES : FILE_PART_MAX_BYTES);
    if (!file) {
      notes.push(`${ref.filename} could not be read: it is no longer in the member's workspace.`);
      continue;
    }
    const attach = (data: Uint8Array | URL) => parts.push({ type: "file", data, mediaType: file.mediaType, filename: ref.filename });
    if (sharedChatId && "bytes" in file) {
      const copy = await shareConversationFile(member.orgId, sharedChatId, { data: file.bytes, filename: ref.filename });
      attach(large ? new URL(UPLOAD_REF + copy.url) : file.bytes);
      shown.push({ ...copy, mediaType: file.mediaType });
      continue;
    }
    if ("bytes" in file) attach(file.bytes);
    else if (!mounted) attach(new URL(UPLOAD_REF + ref.url));
    if (mounted && !sharedChatId && /\.(mp4|webm|mov)$/i.test(ref.filename)) recordings.push(file.path.slice("/workspace/".length));
    shown.push({ url: ref.url, filename: ref.filename, mediaType: file.mediaType });
    notes.push(`${ref.filename} is saved in the member's workspace at ${file.path.slice("/workspace/".length)}.` +
      (large && mounted ? ` It is too large to show here (${Math.ceil(saved.size / 1024 / 1024)} MB), so open it from the workspace.` : ""));
  }
  if (notes.length) parts.splice(text ? 1 : 0, 0, { type: "text", text: `[Files attached in web chat] ${notes.join(" ")}` });
  return { parts, shown, recordings };
}

/**
 * The bytes behind a reference webUploadContent made, for the member whose turn it is. In a shared goal a colleague's
 * files can join the owner's turn, so the conversation's copy is read by whoever may open the conversation.
 */
export async function fetchWebUpload(
  url: string,
  context?: { session: { auth: { current: { attributes: Readonly<Record<string, unknown>> } | null } } },
) {
  const { orgId, userId } = context?.session.auth.current?.attributes ?? {};
  if (!url.startsWith(UPLOAD_REF) || typeof orgId !== "string" || typeof userId !== "string") return null;
  const link = url.slice(UPLOAD_REF.length);
  const own = parseChatUploadUrl(link);
  if (own) {
    const file = own.orgId === orgId && await readChatUpload(orgId, userId, own.hash, own.filename);
    return file ? { bytes: asBuffer(file.bytes), mediaType: file.mediaType, filename: own.filename } : null;
  }
  const shared = chatFileLink(link, authBaseURL());
  const { pathname, searchParams } = new URL(link, authBaseURL());
  const chatId = searchParams.get("chat");
  const key = shared && chatId && await conversationFileKey(orgId, userId, chatId, pathname.split("/").at(-2)!, shared.filename);
  const file = key && await workspaceBlobStore().objects().get(key, undefined, undefined, CHAT_UPLOAD_MAX_BYTES);
  return file ? { bytes: asBuffer(file.bytes), filename: shared.filename } : null;
}

const asBuffer = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
