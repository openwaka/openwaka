import { emptySessionView, foldEvents, openInteractions } from "eve/events";
import type { SessionReader } from "eve/sessions";

/** Match the same request as the web channel's turn.paused handler, even when the chat list no longer holds it. */
export async function waitingWebInteraction(session: Pick<SessionReader, "stream">) {
  const signal = AbortSignal.timeout(5_000);
  // Eve counts lines, not events. Only read an older opening if the recent commits do not decide the wait.
  for (const startIndex of [-32, 0]) {
    const events = await Array.fromAsync(session.stream({ startIndex, follow: false, signal }));
    // An aborted read can end normally, before the event that closed the request.
    if (signal.aborted) return;
    const partial = startIndex < 0 && (events[0]?.meta.position.line ?? 0) > 0;
    const pause = events.findLast(event => event.type === "turn.paused" || event.type === "turn.settled" ||
      event.type === "turn.started" || event.type === "session.ended");
    if (!pause && partial) continue;
    if (pause?.type !== "turn.paused") return;
    const awaiting = openInteractions(foldEvents(emptySessionView(), events)).filter(item =>
      pause.data.awaiting.some(wait => wait.interactionId === item.interactionId));
    // The oldest of several parallel requests can have opened before this page.
    if (partial && awaiting.length < pause.data.awaiting.length) continue;
    const open = awaiting.find(item => item.request.kind !== "sign-in" || item.request.link);
    if (!open || open.answer || (open.request.kind !== "approval" && open.request.kind !== "question")) return;
    return open;
  }
}
