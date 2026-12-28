import { conversationUploadOwner, memberFileResponse } from "@/lib/api/chat-file";
import { chatUploadKey } from "@/lib/api/chat-upload";
import { json, requireOrgMember } from "@/lib/api/org-context";

/**
 * A file the member attached in web chat, from their own workspace inbox. Only they and the people of that goal can
 * open it. For the member the link opens the saved copy as it is now: checking it against the link's digest would take
 * reading the whole file for every range. The others were shown what was attached, never a later edit, so for them the
 * digest is checked.
 */
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; hash: string; filename: string }> }) {
  const { orgId, hash, filename } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const chatId = new URL(request.url).searchParams.get("chat");
  const userId = chatId === null ? ctx.actor.userId : await conversationUploadOwner(orgId, ctx.actor.userId, chatId, hash, filename);
  const key = userId && chatUploadKey(orgId, userId, hash, filename);
  return (key && await memberFileResponse(request, key, filename, userId === ctx.actor.userId ? undefined : hash)) || json({ error: "not_found" }, 404);
}
