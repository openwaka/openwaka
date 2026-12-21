import { db, webThreadId, type decideTeamRequest } from "@waka/db";
import { captureProductEvent } from "./analytics/product-server";
import { authBaseURL } from "./auth/origin";

export async function requestHistory() {
  const { createPostgresState } = await import("@chat-adapter/state-pg");
  const { ThreadHistoryCache } = await import("chat");
  const state = createPostgresState({ client: db.$client, autoCreateSchema: false, keyPrefix: "web" });
  await state.connect();
  return new ThreadHistoryCache(state);
}

export const requestLink = (id: string) => new URL("/team-requests/" + encodeURIComponent(id), authBaseURL()).href;

// Append to the visible history only. Never send a message into an active conversation.
export async function webRequestNotice(memberId: string, id: string, requestId: string, heading: string, body: string) {
  const { Message, paragraph, parseMarkdown, text } = await import("chat");
  const threadId = webThreadId(memberId);
  const formatted = parseMarkdown(`[Review request](${requestLink(requestId)})`);
  formatted.children.unshift(paragraph([text(heading)]), paragraph([text(body)]));
  await (await requestHistory()).append(threadId, new Message({
    id, threadId, text: heading + "\n" + body, formatted, raw: null,
    author: { userId: "Waka", userName: "Waka", fullName: "Waka", isBot: true, isMe: true },
    metadata: { dateSent: new Date(), edited: false }, attachments: [],
  }));
}

export async function reportTeamRequest({ request, recipient, name }: Awaited<ReturnType<typeof decideTeamRequest>>) {
  const { senderMemberId, senderUserId, organizationId } = request;
  if (!recipient.reportText || !senderMemberId || !senderUserId) return;
  try {
    if (!await db.query.member.findFirst({ where: { id: senderMemberId, userId: senderUserId, organizationId } })) return;
    await webRequestNotice(senderMemberId, "report:" + recipient.id, request.id, name + " · " + request.title, recipient.reportText);
  } catch {
    // A committed answer remains readable in Settings even if history is unavailable.
    console.warn("Team request report is available only in Settings.");
  }
}

export function recordRequestDecision({ request, recipient }: Awaited<ReturnType<typeof decideTeamRequest>>) {
  captureProductEvent("waka_team_request_changed", {
    orgId: request.organizationId, userId: recipient.recipientUserId, key: recipient.id + ":" + recipient.status,
  }, {
    action: recipient.status, shared: !!recipient.sharedConnectionId, edited: !!recipient.editedPrompt,
    destination: recipient.runChannel ?? "none",
  });
}
