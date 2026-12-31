import { arrivesOnItsOwn } from "@waka/protocol/web-chat";

const KEY = "waka:stopped-replies";
/** Older ones have scrolled away long ago. */
const KEPT = 40;

/** The messages whose reply the member stopped in this browser, the latest last. The history does not say it. */
export function readStopped(): string[] {
  try {
    const ids: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function noteStopped(messageId: string) {
  const ids = [...readStopped().filter((id) => id !== messageId), messageId].slice(-KEPT);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(ids));
  } catch { /* Private browsing can disable storage. The page still knows it. */ }
}

/**
 * The messages under which the page says it: the reply as far as Waka had written it, or the member's own message where there is
 * none. A scheduled result or a card that arrives after that is no reply.
 */
export function stoppedLines<Message extends { id: string; role: string }>(messages: readonly Message[], stopped: ReadonlySet<string>, textOf: (message: Message) => string): ReadonlySet<string> {
  return new Set(messages.flatMap(({ id, role }, index) => {
    if (role !== "user" || !stopped.has(id)) return [];
    const next = messages.findIndex((message, at) => at > index && (message.role === "user" || !arrivesOnItsOwn(textOf(message))));
    return [messages[next]?.role === "assistant" ? messages[next].id : id];
  }));
}
