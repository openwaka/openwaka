"use client";

import { useEffect, useState } from "react";
import { Check, LoaderCircle, Tag, X } from "lucide-react";
import { toast } from "sonner";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { previewOrgPromotion } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import type { PromotionInput, PromotionQuote } from "@/lib/billing/stripe";
import type { Plan } from "@/lib/billing-model";
import { useLocale } from "@/lib/i18n";
import type { BillingFormat } from "./billing-format";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useWorkbenchOrg } from "./workbench-state";

export function OfferTeam({ disabled, returnUrl, onSwitching }: {
  disabled?: boolean; returnUrl?: string; onSwitching?: (busy: boolean) => void;
}) {
  const { organizations, orgId } = useWorkbenchOrg();
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  async function pick(organizationId: string) {
    setBusy(true);
    onSwitching?.(true);
    const result = await authClient.organization.setActive({ organizationId }).catch(() => null);
    if (!result || result.error) {
      setBusy(false);
      onSwitching?.(false);
      toast.error(t("accountErrorSwitch"));
      return;
    }
    trackProductEvent("waka_team_switched", { org_id: organizationId, entry_point: "picker", team_count: organizations.length });
    window.location.replace(returnUrl ?? window.location.href);
  }
  return (
    <label className="flex min-w-0 items-center justify-between gap-3 text-sm">
      <span className="shrink-0 text-muted-foreground">{t("orgSwitcherLabel")}</span>
      {organizations.length > 1 ? (
        <select className="h-10 min-w-0 truncate rounded-md border border-input bg-card px-2 text-base sm:text-sm"
          value={orgId ?? ""} disabled={busy || disabled} onChange={event => void pick(event.target.value)}>
          {organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
        </select>
      ) : <span className="truncate font-medium">{organizations[0]?.name}</span>}
    </label>
  );
}

/** Editing immediately invalidates the previous total. Only the most recent input can publish a price. */
export function usePromotion(orgId: string, offer: string | null, currency: string, format: BillingFormat) {
  const { copy, fill } = format;
  const { t } = useLocale();
  const [request, setRequest] = useState<PromotionInput | null>(() => offer !== null ? { offer } : null);
  const [result, setResult] = useState<PromotionQuote | string | null>(null);
  const checking = request !== null && result === null;
  const quote = typeof result === "object" ? result : null;
  const linked = request && "offer" in request;
  const code = request && "code" in request ? request.code : quote?.code ?? "";
  useEffect(() => {
    if (!request) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      const value = await previewOrgPromotion(orgId, request);
      if (active) setResult(typeof value === "string" || value.currency === currency ? value : "currency");
    }, "offer" in request ? 0 : 350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [currency, orgId, request]);

  function edit(next: string) {
    if (linked) {
      const url = new URL(window.location.href);
      url.searchParams.delete("offer");
      window.history.replaceState(null, "", url);
    }
    setRequest(next.trim() ? { code: next } : null);
    setResult(null);
  }

  const error = typeof result !== "string" ? "" : result === "used" ? copy.promotionUsed
    : result === "expired" ? copy.promotionExpired : result === "currency" ? copy.promotionCurrency
    : result === "subscribed" ? copy.promotionSubscribed : result === "ineligible" ? copy.promotionPlan
    : result === "invalid" ? copy.promotionInvalid : copy.promotionUnavailable;
  const price = (plan: Plan) => quote?.plans.find(row => row.name === plan.name && row.priceCents === plan.priceCents);

  function field(pending: boolean) {
    return (
      <div className="grid min-w-0 gap-1.5">
        <div className="relative flex items-center">
          <span aria-hidden className="pointer-events-none absolute left-3 text-muted-foreground">
            {checking ? <LoaderCircle className="size-4 animate-spin" /> : quote ? <Check className="size-4 text-primary" /> : <Tag className="size-4" />}
          </span>
          <Input aria-label={copy.promotionCode} placeholder={checking && linked ? copy.checkingCode : copy.promotionCode}
            autoComplete="off" spellCheck={false} maxLength={500} className={`h-11 pr-11 pl-10 ${quote ? "border-primary/30 bg-primary/5 font-medium text-primary" : ""}`}
            disabled={pending} value={code} onChange={event => edit(event.target.value)}
            aria-invalid={Boolean(error)} aria-describedby="promotion-status" />
          {request && <Button variant="ghost" size="icon" className="absolute right-1" disabled={pending} aria-label={copy.removeCode} onClick={() => edit("")}><X /></Button>}
        </div>
        <span id="promotion-status" role="status" className={error ? "text-[13px] text-destructive" : "sr-only"}>
          {checking ? copy.checkingCode : quote ? fill(copy.appliedCode, { code: quote.code }) : error}
          {error === copy.promotionUnavailable && request && <button disabled={pending} className="ml-2 underline" onClick={() => { setResult(null); setRequest({ ...request }); }}>{t("retry")}</button>}
        </span>
      </div>
    );
  }

  const returnOffer = quote?.shareable ? quote.id : linked ? request.offer : null;
  return { quote, price, field, returnOffer, blocked: !quote && Boolean(request), reject: setResult };
}
