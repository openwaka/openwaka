import type { UIMessage } from "ai";

import { lastReplyAt, mainChatMark, type ChatMark } from "./conversations";

const KEY = "waka:main-chat-read:";
/** A read this soon after the member left the main chat has nothing they did not see. A reply that was streamed there has no time yet. */
const JUST_LEFT_MS = 5_000;
let leftAt = 0;

function stored(orgId: string) {
  try {
    return window.localStorage.getItem(KEY + orgId);
  } catch {
    return null; // Private browsing can disable storage.
  }
}

/** The member has seen what Waka wrote in their main chat up to this time. Kept in this browser, because the server only records it for the others. */
export function noteMainChatRead(orgId: string, at: string) {
  const known = stored(orgId);
  try {
    if (known === null || at > known) window.localStorage.setItem(KEY + orgId, at);
  } catch { /* Private browsing can disable storage. */ }
}

export function noteMainChatLeft() {
  leftAt = Date.now();
}

/** How the main chat stands, without marking it as read. Before the first visit in this browser, everything in it counts as read. */
export async function readMainChat(orgId: string): Promise<{ mark: ChatMark | null }> {
  const response = await fetch("/eve/v1/web?unread=1", { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const history = await response.json() as { messages: UIMessage[]; running?: unknown }, last = lastReplyAt(history);
  const known = Date.now() - leftAt < JUST_LEFT_MS ? null : stored(orgId);
  if (known === null) noteMainChatRead(orgId, last);
  return { mark: mainChatMark(history, known ?? last) };
}
