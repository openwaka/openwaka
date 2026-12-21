import { Suspense } from "react";

import { DubReferral } from "@/components/landing/dub-referral";
import { dubAttributionEnabled } from "@/lib/partner-program";

/** The public site and product Docs record a partner click when attribution is configured at build time. */
export function DubReferralScript() {
  if (!dubAttributionEnabled()) return null;
  return (
    <Suspense fallback={null}>
      <DubReferral domain={process.env.DUB_REFERRAL_DOMAIN?.trim()} />
    </Suspense>
  );
}
