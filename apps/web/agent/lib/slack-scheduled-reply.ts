import { aroundFirstUpdate } from "./first-update";
import { unfinishedRunLine } from "./scheduled-result";

/** Scheduled text and chart replies carry the same heading, continuation link and first-update button. */
export async function scheduledSlackReply(segmentId: string, value: string, attrs: Record<string, unknown>, muted: boolean) {
  const { eventHeading, scheduledReminderId } = attrs;
  const { line, stopped } = eventHeading ? { line: "", stopped: false } : await unfinishedRunLine(segmentId, true, muted ? undefined : "thread");
  const first = await aroundFirstUpdate(scheduledReminderId);
  const heading = eventHeading ?? first?.lead;
  return { text: (heading ? heading + "\n\n" : "") + value + line, stopped, actions: first?.actions };
}
