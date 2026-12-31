import type { SpanExportPolicy } from "eve/instrumentation/otel";

import { excludedServices } from "./trace-exclusion";

/** Text that Eve's own redaction leaves on a span. */
const UNREDACTED_TEXT = new Set(["ai.extraction.answers", "ai.settings.output", "exception.message"]);

/**
 * What Vercel Agent Runs receives. Eve decides about a span when it starts, and a session can be marked later in that same
 * turn, so once any service is excluded the content of every session stays out. IDs, model, tokens, timings and status stay.
 */
export function agentRunsPolicy(env?: Readonly<Record<string, string | undefined>>): SpanExportPolicy | undefined {
  if (!excludedServices(env).length) return undefined;
  return {
    span: () => ({ redact: true, inputs: true, outputs: true }),
    attribute: ({ key }) => ({ emit: !UNREDACTED_TEXT.has(key) }),
  };
}
