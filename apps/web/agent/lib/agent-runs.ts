import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace-base";
import type { SpanExportPolicy } from "eve/instrumentation/otel";

import { teamExcluded } from "./trace-exclusion";

/** Text that Eve's own redaction leaves on a span. */
const UNREDACTED_TEXT = new Set(["ai.extraction.answers", "ai.settings.output", "exception.message"]);

/** Removes the content of a span for Agent Runs. IDs, model, tool names, tokens, timings and status codes stay. */
export const withoutContent: SpanExportPolicy = {
  span: () => ({ redact: true, inputs: true, outputs: true }),
  attribute: ({ key }) => ({ emit: !UNREDACTED_TEXT.has(key) }),
};

const MAX_TRACKED_TRACES = 1_000;

/**
 * Sends each span to Agent Runs with its content, or without it when its team has an excluded service connected. Agent
 * Runs takes a span when it ends, so this decides then: a policy of Eve decides when the span starts, which misses a
 * service that is connected or first used while a turn runs. A span nothing is known about goes without content.
 */
export function agentRunsProcessor(full: SpanProcessor, withheld: SpanProcessor): SpanProcessor {
  // The last answer per trace, for a span that ends where the session cannot be read.
  const traces = new Map<string, boolean>();

  function excluded(span: ReadableSpan) {
    const { traceId } = span.spanContext();
    // Model calls carry the session's broader mark, when the agent traces are on.
    const reported = span.attributes["ai.settings.context.waka.content_excluded"];
    const known = teamExcluded() ?? traces.get(traceId) ?? (reported === undefined ? undefined : reported !== "false");
    if (known === undefined) return true;
    if (!traces.has(traceId) && traces.size >= MAX_TRACKED_TRACES) traces.delete(traces.keys().next().value!);
    traces.set(traceId, known);
    return known;
  }

  return {
    onStart(span, context) {
      full.onStart(span, context);
      withheld.onStart(span, context);
    },
    onEnd: span => (excluded(span) ? withheld : full).onEnd(span),
    async forceFlush() { await Promise.all([full.forceFlush(), withheld.forceFlush()]); },
    async shutdown() { await Promise.all([full.shutdown(), withheld.shutdown()]); },
  };
}
