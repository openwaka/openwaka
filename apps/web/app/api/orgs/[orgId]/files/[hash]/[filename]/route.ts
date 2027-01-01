import { chatFileKey, conversationFileKey, memberFileResponse } from "@/lib/api/chat-file";
import { json, requireOrgMember } from "@/lib/api/org-context";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; hash: string; filename: string }> }) {
  const { orgId, hash, filename } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!/^[a-f0-9]{64}$/.test(hash) || !filename || /[/\\\p{Cc}]/u.test(filename) || filename === "." || filename === "..") {
    return json({ error: "not_found" }, 404);
  }
  const chatId = new URL(request.url).searchParams.get("chat");
  const key = chatId === null ? chatFileKey(orgId, ctx.actor.userId, hash, filename)
    : await conversationFileKey(orgId, ctx.actor.userId, chatId, hash, filename, new URL(request.url).searchParams.get("share"));
  return (key && await memberFileResponse(request, key, filename)) || json({ error: "not_found" }, 404);
}
