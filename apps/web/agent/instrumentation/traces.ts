import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { disableInstrumentation } from "eve/instrumentation";
import { otelIntegration } from "eve/instrumentation/otel";
import { logEvent } from "../../lib/event-log";
import { agentTraceConfig, agentTraceProcessor, redactLinks, traceDimensions, traceExclusion } from "../lib/agent-trace";
import { OtlpJsonTraceExporter } from "../lib/otlp-trace-exporter";

const config = agentTraceConfig(process.env);
export default config ? otelIntegration({
  spanProcessors: [agentTraceProcessor(new BatchSpanProcessor(
    new OtlpJsonTraceExporter({
      url: config.url, headers: config.headers, timeoutMs: 2_000,
      onError: (reason) => logEvent("trace.export_failed", { reason }, "ERROR"),
    }),
    { maxExportBatchSize: 64, scheduledDelayMillis: 1_000, exportTimeoutMillis: 2_000 },
  ))],
  runtimeContext({ session }) {
    const exclusion = traceExclusion();
    const dimensions = traceDimensions(session.auth.current);
    return exclusion ? { ...dimensions, ...exclusion } : dimensions;
  },
  exportPolicy: {
    attribute({ value }) {
      if (typeof value === "string") return { replace: true, value: redactLinks(value) };
      if (Array.isArray(value) && value.every((v) => typeof v === "string")) return { replace: true, value: value.map(redactLinks) };
      return { emit: true };
    },
  },
}) : disableInstrumentation();
