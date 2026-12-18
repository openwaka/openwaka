import { createHash } from "node:crypto";
import { PostHog } from "posthog-node";

import { afterResponse } from "../after-response";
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
export function conversionId(event: Conversion, id: string) {
  const hex = createHash("sha256").update(`${event}:${id}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Capture a committed conversion without delaying the caller: after the response in Next.js, in the background in the Eve
 * agent and in scripts. Signup also sets the profile email. `extra` holds IDs, fixed names, amounts and consented click data, never
 * names, emails, URLs or text a person typed. PostHog drops a repeat with the same `uuid` and `timestamp`.
 */
export function captureConversion(
  event: Conversion,
  userId: string,
  email?: string,
  extra?: Record<string, string | number | boolean>,
  once?: { uuid: string; timestamp: Date },
) {
  const config = analyticsConfig(process.env.POSTHOG_KEY, process.env.POSTHOG_HOST);
  if (!config) return;
  const { key, host } = config;
  const send = async () => {
    try {
      const client = new PostHog(key, { host, flushAt: 1, flushInterval: 0, fetchRetryCount: 0, requestTimeout: 3000, disableGeoip: true });
      try {
        await client.captureImmediate({
          distinctId: userId,
          event,
          ...once,
          properties: { source: "web", product: "waka", ...extra, ...(email && { $set: { email } }) },
        });
      } catch {
        console.warn("Product analytics delivery failed");
      } finally {
        await client.shutdown().catch(() => {});
      }
    } catch {
      console.warn("Product analytics delivery failed");
    }
  };
  afterResponse(send);
}
