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
