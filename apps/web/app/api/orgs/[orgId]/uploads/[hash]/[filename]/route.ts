import { chatFileResponse, conversationUploadOwner } from "@/lib/api/chat-file";
import { readChatUpload } from "@/lib/api/chat-upload";
import { json, requireOrgMember } from "@/lib/api/org-context";

/** A file the member attached in web chat, from their own workspace inbox. Only they and the people of that goal can open it. */
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; hash: string; filename: string }> }) {
  const { orgId, hash, filename } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const chatId = new URL(request.url).searchParams.get("chat");
  const userId = chatId === null ? ctx.actor.userId : await conversationUploadOwner(orgId, ctx.actor.userId, chatId, hash, filename);
  const file = userId && await readChatUpload(orgId, userId, hash, filename);
  return file ? chatFileResponse(request, file.bytes, filename) : json({ error: "not_found" }, 404);
}
