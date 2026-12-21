"use client";

import { Analytics as DubAnalytics } from "@dub/analytics/react";
import { useSearchParams } from "next/navigation";

import { DUB_WINDOW_DAYS, validDubClick } from "@/lib/analytics/dub-click";

/** DubReferralScript mounts this on public pages. No browser lead/sale tracking or outbound link decoration. */
export function DubReferral({ domain }: { domain?: string }) {
  const params = useSearchParams();
  const clicks = params.getAll("dub_id");
  const keys = params.getAll("via");
  const shortLink = clicks.length === 1 && validDubClick(clicks[0]) && !keys.length;
  // /track/click includes the full URL. Accept only the referral key and campaign tags on direct links.
  const direct = domain && keys.length === 1 && validDubClick(keys[0])
    && [...params.keys()].every((key) => key === "via" || key.startsWith("utm_"));
  if (!shortLink && !direct) return null;
  // Host-only, so the sign-up response can expire it. Secure follows the page, so a plain-HTTP self-host still keeps it.
  const secure = typeof location !== "undefined" && location.protocol === "https:";
  return <DubAnalytics
    domainsConfig={direct ? { refer: domain } : undefined}
    cookieOptions={{ domain: "", path: "/", sameSite: "lax", secure, expiresInDays: DUB_WINDOW_DAYS }}
  />;
}
