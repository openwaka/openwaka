import "server-only";
import { nextRefreshDelayMs, type NextRefreshInput } from "@/lib/live-data-refresh";
import { LiveDataRefreshClient } from "./live-data-refresh-client";

/**
 * Keeps live connected-account data fresh while the page stays open.
 * Computes the delay from the server clock so client clock skew cannot trigger early refreshes,
 * and renders nothing on previews, stopped sources, or pages without live data.
 */
export function LiveDataRefresh({ nextRefreshAt }: { nextRefreshAt?: NextRefreshInput }) {
  const now = Date.now();
  const waitMs = nextRefreshDelayMs(nextRefreshAt, now);
  if (waitMs === null) return null;
  return <LiveDataRefreshClient waitMs={waitMs} checkedAt={now} />;
}
