"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { BillingReport } from "@/lib/api/billing";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { defaultUpgradePlan, stripeBilling } from "@/lib/billing-model";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { useBillingFormat } from "./billing-format";
import { PlanSelection } from "./billing-plan";
import { OfferTeam } from "./billing-promotion";
import { PageLoadError } from "./page-header";
import { buttonVariants } from "./ui/button";
import { Skeleton } from "./ui/skeleton";
import { WakaMark } from "./waka-mark";
import { useWorkbenchOrg } from "./workbench-state";

export function CheckoutView({ creditUsd, offer, preferredValueMicros, returning }: {
  creditUsd: string; offer: string | null; preferredValueMicros?: string; returning: boolean;
}) {
  const { orgId, role } = useWorkbenchOrg();
  const { data, error, reload } = useOrgResource(orgId ? orgResources.billing(orgId) : null);
  const report = data as BillingReport | undefined;
  const stripe = report ? stripeBilling(report) : null;
  const format = useBillingFormat(stripe?.currency ?? "usd", creditUsd);
  const { copy } = format;
  const [target, setTarget] = useState<string>();
  const plan = stripe && defaultUpgradePlan(stripe.plans, preferredValueMicros);
  const eligibility = !isOrgAdminRole(role) ? "member" : report?.subscription ? "subscribed" : plan ? "admin" : "unavailable";
  const reported = useRef<string | null>(null);

  useEffect(() => {
    if (!orgId || !report || returning || !offer?.startsWith("promo_") || reported.current === orgId) return;
    reported.current = orgId;
    trackProductEvent("waka_offer_opened", { org_id: orgId, eligibility });
  }, [eligibility, offer, orgId, report, returning]);

  useEffect(() => {
    // Back from Stripe must check the current team and quote again, even on a browser cache hit.
    function restore(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  return (
    <div className="min-h-svh bg-background px-4 pb-8 text-foreground sm:px-8">
      <header className="mx-auto flex max-w-[880px] items-center justify-between py-4 sm:py-6">
        <Link href="/" className="flex items-center gap-2 text-[15px] font-semibold"><WakaMark className="size-7" />Waka</Link>
        <Link href="/billing" className="text-sm text-muted-foreground hover:text-foreground">{copy.title}</Link>
      </header>
      <main className="mx-auto max-w-[880px] pt-2 sm:pt-10">
          {error ? <PageLoadError message={copy.loadError} onRetry={() => void reload()} />
            : !orgId || !report ? <div className="grid gap-5 md:grid-cols-[1.1fr_1fr] md:gap-10"><Skeleton className="h-96 w-full" /><Skeleton className="h-96 w-full" /></div>
            : eligibility === "admin" && stripe && plan ? (
              <PlanSelection key={orgId} checkout={{ offer }} orgId={orgId} format={format} data={stripe}
                pix={stripe.currency === "brl"} target={target ?? plan.name} onTarget={setTarget} freeMicros={report.breakdown.freeMicros} />
            ) : (
              <div className="flex max-w-md flex-col items-start gap-5">
                {eligibility === "unavailable" ? <PageLoadError message={copy.loadError} onRetry={() => void reload()} /> : (
                  <div role="status" className="space-y-2">
                    <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{eligibility === "member" ? copy.offerMemberTitle : copy.offerSubscribedTitle}</h1>
                    <p className="text-[15px] text-muted-foreground">{eligibility === "member" ? copy.offerMemberBody : copy.offerSubscribedBody}</p>
                  </div>
                )}
                <OfferTeam />
                {eligibility === "subscribed" && <Link href="/billing" className={buttonVariants({ size: "lg", className: "h-11 max-sm:w-full" })}>{copy.viewBilling}</Link>}
              </div>
            )}
      </main>
    </div>
  );
}
