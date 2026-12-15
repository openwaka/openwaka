// The .js entry also loads in the Eve agent, which imports the auth config for web chat (Node ESM needs the extension).
import { after } from "next/server.js";
import { PostHog } from "posthog-node";

import { analyticsConfig } from "./config";

type Conversion =
  | "waka_signed_up"
  | "waka_signed_in"
  | "waka_team_created"
  | "waka_member_invited"
  | "waka_invite_accepted"
  | "waka_scheduled_task_created";

/** Capture committed conversions after the response. Signup also sets the profile email. */
export function captureConversion(
  event: Conversion,
  userId: string,
  email?: string,
  extra?: Record<string, string | number | boolean>,
) {
  const config = analyticsConfig(process.env.POSTHOG_KEY, process.env.POSTHOG_HOST);
  if (!config) return;
  const { key, host } = config;
  try {
    after(async () => {
      const client = new PostHog(key, { host, flushAt: 1, flushInterval: 0, fetchRetryCount: 0, requestTimeout: 3000, disableGeoip: true });
      try {
        await client.captureImmediate({
          distinctId: userId,
          event,
          properties: { source: "web", product: "waka", ...extra, ...(email && { $set: { email } }) },
        });
      } catch {
        console.warn("Product analytics delivery failed");
      } finally {
        await client.shutdown().catch(() => {});
      }
    });
  } catch {
    // Auth is also called by local scripts outside a Next.js request.
  }
}
