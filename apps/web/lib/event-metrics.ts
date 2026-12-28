import { randomUUID } from "node:crypto";

import { waitUntil } from "@vercel/functions";
import type { Counter, Gauge, Meter } from "@opentelemetry/api";
import { ExportResultCode } from "@opentelemetry/core";
import { AggregationTemporality, InstrumentType, type PushMetricExporter } from "@opentelemetry/sdk-metrics";

import { WEB_SERVICE_NAME } from "./telemetry";

/**
 * Alerting metrics exported over OTLP/HTTP next to the event logs; see docs/observability.md#alert-metrics.
 * Off unless an OTLP metrics destination is set. Labels carry only platform, internal IDs and enum codes:
 * never tokens, phone numbers or user data.
 */
export type MetricsSink = { meter: Meter; flush(): Promise<void> };
type Instruments = {
  up: Gauge; checks: Counter; httpFailed: Counter;
  reminderCronUp: Gauge; reminderOverdue: Gauge; modelCost: Counter; modelFailed: Counter;
  starterGranted: Counter;
};
type Target = { sink: MetricsSink; instruments: Instruments };

export function eventMetricsEnabled(env: Record<string, string | undefined>): boolean {
  if (env.OTEL_SDK_DISABLED?.trim().toLowerCase() === "true") return false;
  if (env.OTEL_METRICS_EXPORTER?.trim().toLowerCase() === "none") return false;
  return Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT?.trim());
}

function withInstruments(sink: MetricsSink): Target {
  const { meter } = sink;
  return {
    sink,
    instruments: {
      up: meter.createGauge("openwaka.channel.up", { description: "1 when the last channel health check passed, else 0" }),
      checks: meter.createCounter("openwaka.channel.health_checks", { description: "Channel health checks by result" }),
      reminderCronUp: meter.createGauge("openwaka.reminder.cron_up", { description: "1 when the reminder tick succeeded, else 0" }),
      reminderOverdue: meter.createGauge("openwaka.reminder.overdue", { description: "Active reminders over five minutes past due after dispatch" }),
      modelCost: meter.createCounter("openwaka.model.cost_usd", { description: "Settled model cost in US dollars" }),
      modelFailed: meter.createCounter("openwaka.model.failed", { description: "Failed model attempts by reason" }),
      httpFailed: meter.createCounter("openwaka.http.failed", { description: "Server requests that threw" }),
      starterGranted: meter.createCounter("openwaka.starter.granted_usd", { description: "Issued starter credit grants in US dollars" }),
    },
  };
}

let target: Promise<Target> | undefined;

/** Replace the exporter, for tests. */
export function setMetricsSink(value: MetricsSink | undefined) {
  target = value && Promise.resolve(withInstruments(value));
}

const DEFAULT_EXPORT_RETRY_DELAY_MS = 1_000;

/**
 * Export a gauge only in the collection after it was recorded. Cumulative gauges repeat their last value on every
 * collection, so a warm instance would keep reporting a stale `openwaka.channel.up` after the schedule stopped and hide
 * both a missing heartbeat and a newer 0 from another instance. Counters keep the exporter's temporality.
 * Because a failed delta collection would otherwise drop the gauge until the next tick, a failed export retries once
 * with the same collected snapshot.
 */
export function freshGauges(exporter: PushMetricExporter, options: { retryDelayMs?: number } = {}): PushMetricExporter {
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_EXPORT_RETRY_DELAY_MS;
  const pendingRetries = new Set<() => void>();
  let closed = false;
  const runExport = (metrics: Parameters<PushMetricExporter["export"]>[0], done: Parameters<PushMetricExporter["export"]>[1]) => {
    try {
      exporter.export(metrics, done);
    } catch (error) {
      done({ code: ExportResultCode.FAILED, error: error instanceof Error ? error : new Error(String(error)) });
    }
  };
  return {
    export(metrics, done) {
      runExport(metrics, (result) => {
        if (result.code === ExportResultCode.SUCCESS || closed) return done(result);
        const cancel = () => {
          clearTimeout(timer);
          pendingRetries.delete(cancel);
          done(result);
        };
        const timer = setTimeout(() => {
          pendingRetries.delete(cancel);
          runExport(metrics, done);
        }, retryDelayMs);
        pendingRetries.add(cancel);
      });
    },
    forceFlush: () => exporter.forceFlush(),
    async shutdown() {
      closed = true;
      for (const cancel of Array.from(pendingRetries)) cancel();
      await exporter.shutdown();
    },
    selectAggregation: exporter.selectAggregation?.bind(exporter),
    selectAggregationTemporality: (type) => type === InstrumentType.GAUGE ? AggregationTemporality.DELTA
      : exporter.selectAggregationTemporality?.(type) ?? AggregationTemporality.CUMULATIVE,
  };
}

async function otlpMetrics(env: Record<string, string | undefined>): Promise<MetricsSink> {
  const [{ MeterProvider, PeriodicExportingMetricReader }, { OTLPMetricExporter }, { resourceFromAttributes }] = await Promise.all([
    import("@opentelemetry/sdk-metrics"), import("@opentelemetry/exporter-metrics-otlp-proto"), import("@opentelemetry/resources"),
  ]);
  // The exporter reads OTEL_EXPORTER_OTLP_METRICS_ENDPOINT (or the base endpoint + /v1/metrics), the OTLP headers and
  // the temporality preference for counters (default cumulative).
  const provider = new MeterProvider({
    resource: resourceFromAttributes({
      "service.name": env.OTEL_SERVICE_NAME?.trim() || WEB_SERVICE_NAME,
      // Cumulative series from concurrent serverless instances must not merge: each process is its own instance.
      "service.instance.id": randomUUID(),
      "deployment.environment.name": env.VERCEL_ENV || env.NODE_ENV || "development",
    }),
    readers: [new PeriodicExportingMetricReader({ exporter: freshGauges(new OTLPMetricExporter()), exportIntervalMillis: 60_000 })],
  });
  return { meter: provider.getMeter("waka.events"), flush: () => provider.forceFlush() };
}

function current(): Promise<Target> | undefined {
  const env = process.env;
  if (env.NEXT_RUNTIME === "edge" || !eventMetricsEnabled(env)) return undefined;
  return target ??= otlpMetrics(env).then(withInstruments);
}

/** Record one channel health result. Never throws. */
export async function recordChannelHealth(result: { platform: string; ok: boolean; reason?: string; channel_id?: string }) {
  try {
    const metrics = await current();
    if (!metrics) return;
    const { platform, ok, reason, channel_id } = result;
    metrics.instruments.up.record(ok ? 1 : 0, { platform, ...(channel_id && { channel_id }) });
    metrics.instruments.checks.add(1, { platform, ok, ...(reason && { reason }) });
  } catch { /* Telemetry is best effort. */ }
}

export async function recordReminderTick(ok: boolean, overdue?: number) {
  try {
    const metrics = await current();
    metrics?.instruments.reminderCronUp.record(ok ? 1 : 0);
    if (overdue !== undefined) metrics?.instruments.reminderOverdue.record(overdue);
  } catch { /* Telemetry is best effort. */ }
}

export type ModelFailureReason = "rate_limit" | "timeout" | "server_error" | "error";

/** Eve can settle usage and model attempts in separate serverless invocations. */
function recordModelPoint(record: (instruments: Instruments) => void) {
  try {
    const recorded = current()?.then(async ({ instruments }) => {
      record(instruments);
      if (process.env.VERCEL) await flushMetrics();
    }).catch(() => { /* Telemetry is best effort. */ });
    if (recorded && process.env.VERCEL) waitUntil(recorded);
  } catch { /* Telemetry is best effort. */ }
}

export function recordModelCost(costUsd: number | undefined) {
  if (typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd > 0) {
    recordModelPoint(({ modelCost }) => modelCost.add(costUsd));
  }
}

export function recordModelFailure(reason: ModelFailureReason) {
  recordModelPoint(({ modelFailed }) => modelFailed.add(1, { reason }));
}

export function recordStarterGrantedUsd(amountUsd: number, stage: string) {
  if (typeof amountUsd === "number" && Number.isFinite(amountUsd) && amountUsd > 0) {
    recordModelPoint(({ starterGranted }) => starterGranted.add(amountUsd, { stage }));
  }
}

/** Count a server request that threw. Labels are bounded: no route path. Never throws. */
export async function recordHttpFailed(labels: { route_type: string; method: string }) {
  try {
    (await current())?.instruments.httpFailed.add(1, labels);
  } catch { /* Telemetry is best effort. */ }
}

/** Export everything recorded so far. Serverless functions call this before they return. Never throws. */
export async function flushMetrics() {
  try {
    if (target) await (await target).sink.flush();
  } catch { /* Telemetry is best effort. */ }
}
