import { billingEnabled, readCreditUsd } from "@waka/db/credits";
import { notFound } from "next/navigation";
import { CheckoutView } from "@/components/checkout-view";
import { TEAM_TIERS } from "@/components/landing/pricing-copy";
import { creditsToMicros } from "@/lib/billing-model";

export const dynamic = "force-dynamic";

export default async function CheckoutPage({ searchParams }: {
  searchParams: Promise<{ tier?: string; offer?: string | string[]; allowance?: string }>;
}) {
  if (!billingEnabled()) notFound();
  const { tier, offer, allowance } = await searchParams;
  const creditUsd = readCreditUsd();
  const preferred = TEAM_TIERS.find((option) => option.id === tier);
  // A malformed offer must not silently open an undiscounted checkout.
  const link = Array.isArray(offer) ? "" : offer ?? null;
  return (
    <CheckoutView key={JSON.stringify([link, tier, allowance])} creditUsd={creditUsd} offer={link}
      preferredValueMicros={preferred ? creditsToMicros(preferred.credits, creditUsd) : allowance}
      returning={Boolean(allowance)} />
  );
}
