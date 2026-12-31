import type { SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { disableInstrumentation } from "eve/instrumentation";
import { agentRuns } from "eve/instrumentation/otel";

import { agentRunsProcessor, withoutContent } from "../lib/agent-runs";
import { excludedServices } from "../lib/trace-exclusion";

function destination() {
  const runs = agentRuns();
  if (!excludedServices().length) return runs;
  const [full] = runs.spanProcessors as SpanProcessor[];
  const [withheld] = agentRuns({ exportPolicy: withoutContent }).spanProcessors as SpanProcessor[];
  return { ...runs, spanProcessors: [agentRunsProcessor(full, withheld)] };
}

// Eve's default without this file: export on Vercel previews and production only.
export default ["preview", "production"].includes(process.env.VERCEL_ENV ?? "") ? destination() : disableInstrumentation();
