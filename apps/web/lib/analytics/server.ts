import { createHash } from "node:crypto";
import { PostHog } from "posthog-node";

import { afterResponse } from "../after-response";
import type { ProductEvent } from "./product-events";
import { analyticsConfig } from "./config";

type Conversion =
  | "waka_signed_up"
  | "waka_signed_in"
  | "waka_team_created"
  | "waka_member_invited"
  | "waka_invite_accepted"
  | "waka_scheduled_task_created"
  | "waka_channel_connected"
  | "waka_channel_disconnected"
  | "waka_connector_connected"
  | "waka_connector_disconnected"
  | "waka_payment_received";

/** Keep the original invoice UUID format for compatibility with events already in PostHog. */
export function conversionId(event: Conversion | ProductEvent, id: string) {
  const hex = createHash("sha256").update(`${event}:${id}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Capture a committed conversion without delaying the caller: after the response in Next.js, in the background in the Eve
 * agent and in scripts. Signup also sets the profile email, except for Slack accounts and approval-link activation. `extra` holds IDs, fixed names, amounts and consented click data, never
 * names, emails, URLs or text a person typed. PostHog drops a repeat with the same `uuid` and `timestamp`.
 */
export function captureConversion(
  event: Conversion,
  userId: string,
  email?: string,
  extra?: Record<string, string | number | boolean>,
  once?: { uuid: string; timestamp: Date },
) {
  sendAnalytics(event, userId, { source: "web", ...extra, ...(email && { $set: { email } }) }, once);
}

// Immediate capture has no queue to drain. Reuse clients across warm requests,
// replacing them when configuration changes. Never queue a second payment event.
const clients = new Map<boolean, { host: string; key: string; client: PostHog }>();

export function sendAnalytics(
  event: Conversion | ProductEvent,
  distinctId: string,
  properties: Record<string, unknown>,
  once?: { uuid: string; timestamp: Date },
) {
  const config = analyticsConfig(process.env.POSTHOG_KEY, process.env.POSTHOG_HOST);
  if (!config) return;
  const { key, host } = config;
  const retry = !!once && event !== "waka_payment_received" && event !== "waka_signed_up";
  afterResponse(async () => {
    try {
      let cached = clients.get(retry);
      if (!cached || cached.key !== key || cached.host !== host) {
        const client = new PostHog(key, {
          host, flushAt: 1, flushInterval: 0, fetchRetryCount: retry ? 1 : 0,
          requestTimeout: 3000, disableGeoip: true,
          // One small event per request gains nothing from gzip, and compressing in the background can swap two events.
          captureCompression: "none",
        });
        cached = { client, key, host };
        clients.set(retry, cached);
      }
      const orgId = properties.org_id;
      await cached.client.captureImmediate({
        distinctId, event, ...once,
        ...(typeof orgId === "string" && orgId && { groups: { team: orgId } }),
        properties: { ...properties, product: "waka" },
      });
    } catch {
      console.warn("Product analytics delivery failed");
    }
  });
}
