import { logEvent } from "../../lib/event-log";

/** Slack redelivers an event it gets no answer to within this time. */
const ACK_LIMIT_MS = 3_000;
const RETRY_REASONS = new Set(["http_timeout", "too_many_redirects", "connection_failed", "ssl_error", "http_error", "unknown_error"]);
// Only fixed codes are logged. Anything else Slack returns becomes "failed".
const READ_ERRORS = new Set(["ratelimited", "missing_scope", "not_in_channel", "channel_not_found", "thread_not_found"]);

type AckStep = "verify_ms" | "cache_ms";

/** Time one Slack webhook request, from arrival to the answer Slack waits for. Work started with waitUntil is not included. */
export function slackInboundTiming(headers: Headers) {
  const started = performance.now();
  let last = started;
  const steps: Partial<Record<AckStep, number>> = {};
  let accepted = false;
  return {
    step(name: AckStep) {
      const now = performance.now();
      steps[name] = Math.round(now - last);
      last = now;
    },
    accept() { accepted = true; },
    finish(orgId: string, ok: boolean) {
      const now = performance.now();
      const duration = Math.round(now - started);
      const retry = headers.get("x-slack-retry-num");
      const reason = headers.get("x-slack-retry-reason");
      logEvent("slack.inbound", {
        org_id: orgId, duration_ms: duration, ...steps, handoff_ms: Math.round(now - last), ok, accepted,
        retry: retry && /^\d{1,2}$/.test(retry) ? Number(retry) : 0,
        ...(retry && { reason: reason && RETRY_REASONS.has(reason) ? reason : "other" }),
      }, duration >= ACK_LIMIT_MS ? "WARN" : "INFO");
    },
  };
}

export type SlackHistorySource = "slack" | "shared" | "cache" | "cooldown";

/** Record one read of channel or thread history: how long it took, where the answer came from and how it ended. */
export function logSlackHistoryRead(read: {
  orgId?: string; kind: "channel" | "thread"; source: SlackHistorySource; started: number; error?: string;
  /** Slack rate limited the read, even if saved messages could answer it. */
  limited?: boolean;
}) {
  const { error } = read;
  const reason = error ?? (read.limited ? "ratelimited" : undefined);
  logEvent("slack.history_read", {
    org_id: read.orgId, kind: read.kind, source: read.source, duration_ms: Math.round(performance.now() - read.started),
    ok: !error, ...(reason && { reason: reason === "timeout" || READ_ERRORS.has(reason) ? reason : "failed" }),
  }, reason ? "WARN" : "INFO");
}
