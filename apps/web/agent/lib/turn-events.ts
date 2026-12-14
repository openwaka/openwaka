import type { TurnSettledData } from "eve/events";

import { recordModelFailure, type ModelFailureReason } from "../../lib/event-metrics";
import { logEvent, type EventAttributes } from "../../lib/event-log";
import { traceDimensions } from "./agent-trace";

type Caller = Parameters<typeof traceDimensions>[0];

// Start times stay in this instance. A turn that settles on another instance reports no duration.
const startedAt = new Map<string, number>();
const MAX_TRACKED_TURNS = 1024;

/** Organization, channel and trigger of the turn's caller; never its user text. */
export function turnDimensions(caller: Caller): EventAttributes {
  const fields = traceDimensions(caller);
  return { org_id: fields?.["waka.org_id"], platform: fields?.["waka.channel"], trigger: fields?.["waka.trigger"] };
}

export function modelFailed(error: Settled["error"], caller: Caller) {
  let reason: ModelFailureReason = "error";
  // Eve retries can carry a generic code with a normalized Gateway message.
  if (error?.code === "rate_limit_exceeded" || error?.name === "GatewayRateLimitError" || error?.message === "AI Gateway rate-limited the request.") reason = "rate_limit";
  else if (error?.code === "gateway_stream_timeout" || error?.name === "TimeoutError" || error?.name === "GatewayTimeoutError" || error?.message === "AI Gateway ended the model stream before the response finished.") reason = "timeout";
  else if (error?.code === "server_error" || error?.message === "The model provider is overloaded or timing out upstream of AI Gateway.") reason = "server_error";
  logEvent("model.failed", { ...turnDimensions(caller), reason }, "ERROR");
  recordModelFailure(reason);
}

export function turnStarted(turnId: string, now = Date.now()) {
  if (startedAt.size >= MAX_TRACKED_TURNS) startedAt.delete(startedAt.keys().next().value!);
  startedAt.set(turnId, now);
}

type Settled = Pick<TurnSettledData, "turnId" | "outcome" | "error" | "reply"> & { noReply?: boolean };

/**
 * A completed turn logs `turn.completed`, a failed one `turn.failed` with Eve's error code. Cancelled turns log nothing.
 * A completed turn without reply text is tagged `no_reply` when the model chose silence, else `empty_reply`.
 */
export function turnSettled(data: Settled, caller: Caller, now = Date.now()) {
  const started = startedAt.get(data.turnId);
  startedAt.delete(data.turnId);
  if (data.outcome === "completed") {
    const silent = !data.reply?.some((part) => part.trim());
    logEvent("turn.completed", {
      ...turnDimensions(caller), duration_ms: started === undefined ? undefined : Math.max(0, now - started),
      reason: silent ? (data.noReply ? "no_reply" : "empty_reply") : undefined,
    });
  } else if (data.outcome === "failed") {
    logEvent("turn.failed", { ...turnDimensions(caller), reason: data.error?.code ?? "unknown" }, "ERROR");
  }
}
