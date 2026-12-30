"use client";

import { useEffect, useRef } from "react";
import { readSlackConnection } from "../api/real-client";
import { trackProductEvent } from "./product-client";
import type { SlackResultNotice } from "../slack-connection-view";

type Surface = "setup" | "channels";
const prefix = "waka_slack_pending:";

export function rememberSlackStart(orgId: string, entry: Surface) {
  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY || !process.env.NEXT_PUBLIC_POSTHOG_HOST) return;
  try {
    window.sessionStorage.setItem(prefix + orgId, JSON.stringify({ at: Date.now(), entry }));
  } catch {
    // Storage may be disabled. Never interrupt the redirect.
  }
}

export function useSlackReturn(surface: Surface | "login", orgId: string | null, hasResult: boolean, connected?: boolean) {
  useEffect(() => {
    if (hasResult) {
      // The callback can end at login without a team, or switch the active team.
      try {
        for (const key of Object.keys(window.sessionStorage)) {
          if (key.startsWith(prefix)) window.sessionStorage.removeItem(key);
        }
      } catch {
        // Storage may be disabled.
      }
      return;
    }
    if (!orgId || connected === undefined) return;
    const key = prefix + orgId;
    const check = async (restored: boolean) => {
      try {
        const raw = window.sessionStorage.getItem(key);
        if (!raw) return;
        window.sessionStorage.removeItem(key);
        if (connected) return;
        const { at, entry } = JSON.parse(raw);
        if (!Number.isSafeInteger(at) || (entry !== "channels" && entry !== "setup")) return;
        // A cached page predates the trip to Slack. Check that the team is still disconnected.
        if (restored) {
          const { status, body } = await readSlackConnection(orgId);
          if (status !== 200 || body.connected !== false) return;
        }
        trackProductEvent("waka_slack_oauth_abandoned_return", {
          org_id: orgId, entry_point: entry, surface, duration_ms: Math.max(0, Date.now() - at),
        });
      } catch {
        // Blocked storage or a malformed marker gives no signal.
      }
    };
    void check(false);
    const restored = (event: PageTransitionEvent) => { if (event.persisted) void check(true); };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [surface, orgId, hasResult, connected]);
}

export function useSlackNotice(surface: Surface | "login" | "onboarding", result?: SlackResultNotice["result"], orgId?: string | null) {
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!result || result === "connected" || shown.current === result) return;
    shown.current = result;
    trackProductEvent("waka_slack_notice_interacted", { surface, result, action: "shown", org_id: orgId });
  }, [surface, result, orgId]);

  return (action: "retry" | "use_web" | "dismiss") => {
    if (!result || result === "connected") return;
    trackProductEvent("waka_slack_notice_interacted", { surface, result, action, org_id: orgId });
  };
}
