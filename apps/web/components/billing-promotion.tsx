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
import { OrgAvatar } from "./org-avatar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { WakaMark } from "./waka-mark";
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
  const team = organizations.find(org => org.id === orgId) ?? organizations[0];
  if (!team) return null;
  const name = <><OrgAvatar name={team.name} logo={team.logo} className="size-5 rounded-sm text-[11px]" /><span className="truncate">{team.name}</span></>;
  if (organizations.length < 2) return <p className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">{name}</p>;
  return (
    <Select value={team.id} disabled={busy || disabled} onValueChange={value => { if (value && value !== orgId) void pick(value); }}>
      <SelectTrigger aria-label={t("orgSwitcherLabel")} className="max-w-full max-sm:data-[size=default]:h-11"><SelectValue>{name}</SelectValue></SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false}>
        {organizations.map(org => <SelectItem key={org.id} value={org.id} className="max-sm:min-h-11">{org.name}</SelectItem>)}
      </SelectContent>
    </Select>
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

  // A failed link leaves no typed code to correct, so it needs its own wording and a way on at the regular price.
  const deadLink = linked && typeof result === "string" && result !== "unavailable";
  const error = typeof result !== "string" ? "" : deadLink && result === "used" ? copy.offerUsed : deadLink && result === "invalid" ? copy.offerEnded
    : result === "used" ? copy.promotionUsed : result === "first_time" ? copy.promotionFirstTime
    : result === "expired" ? copy.promotionExpired : result === "currency" ? copy.promotionCurrency
    : result === "subscribed" ? copy.promotionSubscribed : result === "ineligible" ? copy.promotionPlan
    : result === "invalid" ? copy.promotionInvalid : copy.promotionUnavailable;
  const price = (plan: Plan) => quote?.plans.find(row => row.name === plan.name && row.priceCents === plan.priceCents);

  /** With `saving`, an applied offer reads as a coupon. Removing it brings the input back. */
  function field(pending: boolean, saving?: string) {
    return (
      <div className="grid min-w-0 gap-1.5">
        {quote && saving ? (
          <div className="flex min-w-0 items-center gap-3">
            <WakaMark aria-hidden className="size-10 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-[17px] leading-snug font-semibold text-primary tabular-nums">{saving}</p>
              <p className="truncate text-[13px] text-muted-foreground">{quote.code}</p>
            </div>
            <Button variant="ghost" size="icon" className="-mr-2 shrink-0 text-muted-foreground max-sm:size-11" disabled={pending} aria-label={copy.removeCode} onClick={() => edit("")}><X /></Button>
          </div>
        ) : <div className="relative flex items-center">
          <span aria-hidden className="pointer-events-none absolute left-3 text-muted-foreground">
            {checking ? <LoaderCircle className="size-4 animate-spin" /> : quote ? <Check className="size-4 text-primary" /> : <Tag className="size-4" />}
          </span>
          <Input aria-label={copy.promotionCode} placeholder={checking && linked ? copy.checkingCode : copy.promotionCode}
            autoComplete="off" spellCheck={false} maxLength={500} className={`h-11 pr-11 pl-10 ${quote ? "border-primary/30 bg-primary/5 font-medium text-primary" : ""}`}
            disabled={pending} value={code} onChange={event => edit(event.target.value)}
            aria-invalid={Boolean(error)} aria-describedby="promotion-status" />
          {request && !deadLink && <Button variant="ghost" size="icon" className="absolute right-1" disabled={pending} aria-label={copy.removeCode} onClick={() => edit("")}><X /></Button>}
        </div>}
        <span id="promotion-status" role="status" className={error ? "text-[13px] text-destructive" : "sr-only"}>
          {checking ? copy.checkingCode : quote ? fill(copy.appliedCode, { code: quote.code }) : error}
          {error === copy.promotionUnavailable && request && <button disabled={pending} className="ml-2 underline" onClick={() => { setResult(null); setRequest({ ...request }); }}>{t("retry")}</button>}
          {(deadLink || result === "first_time") && <button type="button" disabled={pending} className="mt-1.5 block font-medium text-foreground underline underline-offset-[3px]" onClick={() => edit("")}>{copy.regularPrice}</button>}
        </span>
      </div>
    );
  }

  const returnOffer = quote?.shareable ? quote.id : linked ? request.offer : null;
  return { quote, price, field, returnOffer, checking, blocked: !quote && Boolean(request), reject: setResult };
}
