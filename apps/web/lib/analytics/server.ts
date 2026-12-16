// The .js entry also loads in the Eve agent, which imports the auth config for web chat (Node ESM needs the extension).
import { waitUntil } from "@vercel/functions";
import { after } from "next/server.js";
import { PostHog } from "posthog-node";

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

/**
 * Capture a committed conversion without delaying the caller: after the response in Next.js, in the background in the Eve
 * agent and in scripts. Signup also sets the profile email. `extra` holds internal IDs, fixed names and amounts only, never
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
  try {
    after(send);
  } catch {
    // Outside a Next.js request: the Eve agent and local scripts.
    const sent = send();
    if (process.env.VERCEL) waitUntil(sent);
  }
}
