"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import {
  hasMetaPixelRegistrationCookie,
  isMetaPixelExcludedUrl,
  META_PIXEL_REGISTRATION_COOKIE,
} from "@/lib/analytics/meta-pixel";

declare global {
  interface Window {
    fbq?: (...args: unknown[]) => void;
  }
}

function clearRegistrationCookie() {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${META_PIXEL_REGISTRATION_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

/**
 * Fires a Meta Pixel `PageView` on client-side App Router navigations without duplicating the initial page view
 * emitted by the `<head>` base snippet, and consumes the one-shot server registration cookie to emit a single
 * `CompleteRegistration` event after public sign-ups. Skips sensitive token-bearing and document routes.
 */
export function MetaPixelRouteTracker() {
  const pathname = usePathname();
  const lastTrackedPath = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname) return;
    const excluded = isMetaPixelExcludedUrl(pathname, window.location.search);
    if (hasMetaPixelRegistrationCookie(document.cookie)) {
      clearRegistrationCookie();
      if (!excluded && typeof window.fbq === "function") {
        window.fbq("track", "CompleteRegistration");
      }
    }
    if (lastTrackedPath.current === null) {
      lastTrackedPath.current = pathname;
      return;
    }
    if (lastTrackedPath.current === pathname) return;
    lastTrackedPath.current = pathname;
    if (excluded) return;
    if (typeof window.fbq === "function") {
      window.fbq("track", "PageView");
    }
  }, [pathname]);

  return null;
}
