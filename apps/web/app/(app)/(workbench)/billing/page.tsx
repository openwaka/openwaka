import { billingEnabled, readCreditUsd } from "@waka/db/credits";
import { notFound } from "next/navigation";
import { BillingView } from "@/components/billing-view";
import { TEAM_TIERS } from "@/components/landing/pricing-copy";
import { creditsToMicros } from "@/lib/billing-model";

export const dynamic = "force-dynamic";

export default async function BillingPage({ searchParams }: {
  searchParams: Promise<{ checkout?: string; plan?: string; tier?: string }>;
}) {
  if (!billingEnabled()) notFound();
  const { checkout, plan, tier } = await searchParams;
  const creditUsd = readCreditUsd();
  // Only preselect an allowance. Checkout returns use their own parameters and always take precedence.
  const preferred = !checkout && !plan && TEAM_TIERS.find((option) => option.id === tier);
  return (
    <BillingView
      creditUsd={creditUsd}
      checkoutReturned={checkout === "success"}
      expectedPlan={typeof plan === "string" ? plan : undefined}
      preferredValueMicros={preferred ? creditsToMicros(preferred.credits, creditUsd) : undefined}
    />
  );
}
