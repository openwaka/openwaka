import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import { JsonTraceSerializer } from "@opentelemetry/otlp-transformer";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";

const MAX_BODY_BYTES = 3_500_000;

export type TraceExportFailureReason = "timeout" | "network" | `http_${number}`;

class OtlpHttpError extends Error {
  constructor(readonly status: number) {
    super(`OTLP export failed with HTTP ${status}`);
  }
}

function classifyExportError(error: unknown): TraceExportFailureReason {
  if (error instanceof OtlpHttpError && error.status >= 100 && error.status <= 599) return `http_${error.status}`;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "timeout";
  return "network";
}

/**
 * Standard OTLP/HTTP JSON trace exporter for agent traces. It sends only the URL and headers it is given: the SDK's
 * own exporter would also merge OTEL_EXPORTER_OTLP_* headers meant for the Next.js request traces.
 */
export class OtlpJsonTraceExporter implements SpanExporter {
  #pending = new Set<Promise<void>>();
  #stopped = false;

  constructor(private readonly options: {
    url: string; headers: Record<string, string>; timeoutMs?: number; maxBodyBytes?: number; fetch?: typeof fetch;
    onError?: (reason: TraceExportFailureReason) => void;
  }) {}

  export(spans: ReadableSpan[], done: (result: ExportResult) => void): void {
    if (this.#stopped) return done({ code: ExportResultCode.FAILED, error: new Error("exporter is shut down") });
    const request = this.#send(spans).then(
      () => done({ code: ExportResultCode.SUCCESS }),
      (error: unknown) => {
        try { this.options.onError?.(classifyExportError(error)); } catch { /* Telemetry is best effort. */ }
        done({ code: ExportResultCode.FAILED, error: error instanceof Error ? error : new Error(String(error)) });
      },
    );
    this.#pending.add(request);
    void request.finally(() => this.#pending.delete(request));
  }

  async #send(spans: ReadableSpan[]): Promise<void> {
    const body = JsonTraceSerializer.serializeRequest(spans);
    if (!body) throw new Error("could not serialize spans");
    // Receivers cap the request body (PostHog: 4 MB). Split a large batch instead of losing all of it.
    if (body.byteLength > (this.options.maxBodyBytes ?? MAX_BODY_BYTES) && spans.length > 1) {
      const half = Math.ceil(spans.length / 2);
      const results = await Promise.allSettled([this.#send(spans.slice(0, half)), this.#send(spans.slice(half))]);
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
      return;
    }
    const response = await (this.options.fetch ?? fetch)(this.options.url, {
      method: "POST",
      // Header names are case-insensitive: drop a configured Content-Type so fetch does not join two values.
      headers: { ...Object.fromEntries(Object.entries(this.options.headers).filter(([key]) => key.toLowerCase() !== "content-type")), "content-type": "application/json" },
      body: body as Uint8Array<ArrayBuffer>,
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
    });
    await response.body?.cancel().catch(() => {});
    // Status only: a response body can echo request content.
    if (!response.ok) throw new OtlpHttpError(response.status);
  }

  async forceFlush(): Promise<void> {
    await Promise.allSettled([...this.#pending]);
  }

  async shutdown(): Promise<void> {
    this.#stopped = true;
    await this.forceFlush();
  }
}
