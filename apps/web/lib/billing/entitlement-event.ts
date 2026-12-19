import { captureProductEvent } from "../analytics/product-server";

/** Called after the winning invoice grant commits, including promotion of an unpaid grace grant. */
export function captureEntitlement(orgId: string, kind: "plan" | "top_up", paidAt?: number | null) {
  const elapsed = paidAt ? Date.now() - paidAt * 1_000 : -1;
  captureProductEvent("waka_entitlement_applied", { orgId, source: "stripe" }, {
    kind, ...(elapsed >= 0 && { latency_band: elapsed < 60_000 ? "under_minute" : elapsed < 3_600_000 ? "under_hour" : "hour_plus" }),
  });
}
