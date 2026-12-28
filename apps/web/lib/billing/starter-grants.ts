import { db, ensureStarterCredits } from "@waka/db";
import { sql } from "drizzle-orm";
import { captureProductEvent } from "../analytics/product-server";
import { logEvent } from "../event-log";
import { recordStarterGrantedUsd } from "../event-metrics";
import { amountBand } from "./amount-band";

const STARTER_CAP_ALERT_PREFIX = "starter-hourly-cap-alert";

/** Emit at most one operational alert per 15 minutes when the site-wide hourly starter cap pauses issuance. */
export async function reportStarterHourlyCapReached(capMicros: bigint, orgId?: string) {
  try {
    const [row] = await db.execute<{ claimed: boolean }>(sql`
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      VALUES (${STARTER_CAP_ALERT_PREFIX}, 'global', '1', now() + interval '15 minutes')
      ON CONFLICT (key_prefix, cache_key) DO UPDATE
        SET value = '1', expires_at = now() + interval '15 minutes', updated_at = now()
        WHERE chat_state_cache.expires_at IS NULL OR chat_state_cache.expires_at <= now()
      RETURNING true AS claimed
    `, "objects");
    if (!row?.claimed) return;
    logEvent("billing.failed", { reason: "starter_hourly_cap_reached", org_id: orgId }, "ERROR");
    console.warn(JSON.stringify({
      event: "waka.starter_cap.reached",
      orgId: orgId ?? null,
      capUsd: Number(capMicros) / 1_000_000,
    }));
  } catch {
    // Alert reporting must never block team creation or billing reads.
  }
}

export function ensureStarterGrants(orgId: string, userId: string | null, source: "agent" | "web") {
  return ensureStarterCredits(
    orgId,
    undefined,
    (stage, micros) => {
      const amountUsd = Number(micros) / 1_000_000;
      recordStarterGrantedUsd(amountUsd, stage);
      captureProductEvent("waka_starter_stage_unlocked", { orgId, userId, source, key: orgId + ":" + stage }, {
        stage, amount_band: amountBand(amountUsd),
      });
    },
    (_stage, capMicros) => {
      void reportStarterHourlyCapReached(capMicros, orgId);
    },
  );
}
