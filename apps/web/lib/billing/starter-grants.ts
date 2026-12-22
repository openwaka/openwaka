import { ensureStarterCredits } from "@waka/db";
import { captureProductEvent } from "../analytics/product-server";
import { amountBand } from "./amount-band";

export function ensureStarterGrants(orgId: string, userId: string | null, source: "agent" | "web") {
  return ensureStarterCredits(orgId, undefined, (stage, micros) => {
    captureProductEvent("waka_starter_stage_unlocked", { orgId, userId, source, key: orgId + ":" + stage }, {
      stage, amount_band: amountBand(Number(micros) / 1_000_000),
    });
  });
}
