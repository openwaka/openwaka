import type { DynamicContext } from "eve/tools";

export function scheduledTurn({ session }: DynamicContext) {
  const attrs = session.auth.current?.attributes;
  return !!(session.schedule || attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId || attrs?.eventRunId);
}
