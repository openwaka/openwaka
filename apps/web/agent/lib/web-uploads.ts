import type { MessagePart } from "eve/channels";

import { shareConversationFile } from "../../lib/api/chat-file";
import { chatUploadUrl, parseChatUploadUrl, readChatUpload } from "../../lib/api/chat-upload";
import { CHAT_UPLOAD_MAX_FILES } from "../../lib/chat-upload-limits";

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

/**
 * The message Eve receives for web chat text and attached files. Each file is read from the member's own workspace
 * inbox (another member's link finds nothing there) and sent as a file part, so Eve stages it and shows images and
 * PDFs to the model as for a chat-app attachment. A note tells the model where each file is kept.
 */
export async function webUploadContent(text: string, refs: Ref[], member: { orgId: string; userId: string }, sharedChatId?: string) {
  const parts: MessagePart[] = text ? [{ type: "text", text }] : [];
  const shown: WebUpload[] = [];
  const notes: string[] = [];
  for (const ref of refs) {
    const file = await readChatUpload(member.orgId, member.userId, ref.hash, ref.filename);
    if (!file) {
      notes.push(`${ref.filename} could not be read: it is no longer in the member's workspace.`);
      continue;
    }
    parts.push({ type: "file", data: file.bytes, mediaType: file.mediaType, filename: ref.filename });
    if (sharedChatId) {
      const copy = await shareConversationFile(member.orgId, sharedChatId, { data: file.bytes, filename: ref.filename });
      shown.push({ ...copy, mediaType: file.mediaType });
      continue;
    }
    shown.push({ url: ref.url, filename: ref.filename, mediaType: file.mediaType });
    notes.push(`${ref.filename} is saved in the member's workspace at ${file.path.slice("/workspace/".length)}.`);
  }
  if (notes.length) parts.splice(text ? 1 : 0, 0, { type: "text", text: `[Files attached in web chat] ${notes.join(" ")}` });
  return { parts, shown };
}
