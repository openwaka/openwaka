import type { Instrumentation } from "next";

import { validateBillingSettings } from "./lib/billing/settings";
import { validateConnectorOAuthApps } from "./lib/connector-oauth-apps";
import { validateModelEndpoint } from "./lib/model-endpoint";
import { stripQuerySpanProcessor, WEB_SERVICE_NAME, webTelemetryEnabled } from "./lib/telemetry";

/**
 * Next.js calls this once per runtime (Node and Edge) on startup. Register instrumentation only when an export
 * destination is configured.
 * @vercel/otel exports Next.js request spans. The root span's http.status_code supplies the 5xx rate. OTEL_* or
 * the Vercel integration supplies the destination, headers and protocol. Strip query strings containing invite
 * tokens or OAuth codes before export.
 */
export async function register() {
  validateBillingSettings();
  validateConnectorOAuthApps();
  validateModelEndpoint();
  if (process.env.NEXT_RUNTIME === "nodejs") (await import("./lib/auth/apple")).validateAppleSignIn();
  if (!webTelemetryEnabled(process.env)) return;
  const { registerOTel } = await import("@vercel/otel");
  registerOTel({
    serviceName: process.env.OTEL_SERVICE_NAME?.trim() || WEB_SERVICE_NAME,
    spanProcessors: [stripQuerySpanProcessor, "auto"],
    attributes: {
      "deployment.environment.name": process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
    },
  });
}

/**
 * Next.js calls this when a server render, route handler, server action or proxy throws. Log `http.failed` with the
 * route pattern and method, and count `openwaka.http.failed` by route type and method. No request path values,
 * query, headers, body or error text.
 */
export const onRequestError: Instrumentation.onRequestError = async (_error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ logEvent }, { flushMetrics, recordHttpFailed }] = await Promise.all([
    import("./lib/event-log"), import("./lib/event-metrics"),
  ]);
  logEvent("http.failed", {
    route_type: context.routeType,
    route_path: context.routePath.split(/[?#]/)[0],
    method: request.method,
  }, "ERROR");
  await recordHttpFailed({ route_type: context.routeType, method: request.method });
  if (process.env.VERCEL) await flushMetrics();
};
