"use client";

import { analyticsClient } from "./client";
import { productProperties, teamId, type ProductEvent, type ProductFields } from "./product-events";

/** Event-local groups cannot leak across tabs, team switches or logout. */
export function trackProductEvent(event: ProductEvent, fields: ProductFields = {}) {
  const safe = productProperties(event, fields);
  if (!safe) return;
  const orgId = teamId(fields.org_id);
  void analyticsClient().then(client => {
    client?.capture(event, { ...safe, source: "web", ...(orgId && { org_id: orgId, $groups: { team: orgId } }) });
  }).catch(() => {});
}
