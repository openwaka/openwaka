"use client";

import { useState } from "react";
import { ArrowRight, CreditCard, QrCode } from "lucide-react";
import { cn } from "cn";
import { toast } from "sonner";

import { trackProductEvent } from "@/lib/analytics/product-client";
import { amountBand } from "@/lib/billing/amount-band";
import { authClient } from "@/lib/auth/client";
import type { BillingReport } from "@/lib/api/billing";
import { canCancel, currentPlan, defaultChangePlan, defaultUpgradePlan, nextMonth, pixChargeDate, planHint, proration, scheduledPlan, type Plan, type StripeBilling } from "@/lib/billing-model";
import { AuthTitle } from "./auth-shell";
import { capitalize, type BillingFormat } from "./billing-format";
import { BillingOptionGrid } from "./billing-option-grid";
import { OfferTeam, usePromotion } from "./billing-promotion";
import { Button } from "./ui/button";
import { Skeleton } from "./ui/skeleton";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

function reference(orgId: string) {
  return { referenceId: orgId, customerType: "organization" as const, disableRedirect: true };
}

/** Runs a Better Auth Stripe action that answers with a URL (Checkout, the portal, a hosted invoice) and goes there. */
async function redirectToStripe(action: () => Promise<{ data: { url?: string | null } | null }>) {
  try {
    const { data } = await action();
    if (data?.url) {
      window.location.assign(data.url);
      return true;
    }
  } catch {
    // Reported by the caller.
  }
  return false;
}

export function openBillingPortal(orgId: string) {
  return redirectToStripe(() => authClient.subscription.billingPortal({ ...reference(orgId), returnUrl: "/billing" }));
}

export function TeamTrialSummary({ format, trial }: { format: BillingFormat; trial: NonNullable<BillingReport["teamTrial"]> }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-lg font-semibold">{format.copy.teamTrial}</span>
      <p className="text-2sm leading-normal text-muted-foreground">
        {format.fill(format.copy.trialDetails, {
          remaining: format.credits(trial.remainingMicros), total: format.credits(trial.amountMicros),
          date: format.day(trial.expiresAt), time: format.time(trial.expiresAt),
        })}
      </p>
    </div>
  );
}

export function PlanCard({ orgId, starterMicros, freeMicros, teamTrial, format, data, pix, waiting, reload, target, onTarget, onChange }: {
  teamTrial?: BillingReport["teamTrial"];
  freeMicros: string;
  orgId: string; starterMicros?: string; format: BillingFormat; data: StripeBilling; pix: boolean; waiting: boolean; reload: () => Promise<unknown>;
  target?: string; onTarget: (plan: string) => void; onChange: (plan: string) => void;
}) {
  const { copy, fill, money } = format;
  const [pending, setPending] = useState(false);
  const subscription = data.subscription;
  const current = currentPlan(data);
  const next = scheduledPlan(data);
  const free = !subscription;
  const renewal = subscription?.periodEnd ?? null;
  const changeable = Boolean(current && renewal && (subscription?.status === "active" || subscription?.status === "trialing")
    && !subscription.cancelAt && !next);
  const packs = data.topUpPacks ?? data.autoTopUp?.packs ?? [];
  const hint = !waiting && changeable ? planHint(data, packs) : null;
  const sizeOf = (plan: Plan) => format.credits(plan.valueMicros);
  const selectedFreePlan = free
    ? data.plans.find((plan) => plan.name === target) ?? defaultUpgradePlan(data.plans)
    : undefined;
  // The hint's amounts are rough comparisons: whole units of the currency, as in the artboard.
  const whole = (minor: number) => money(Math.round(minor / 100) * 100);

  async function run(action: () => Promise<boolean>) {
    setPending(true);
    const ok = await action();
    if (!ok) {
      setPending(false);
      toast.error(copy.actionError);
    }
  }

  async function restore(done: string) {
    setPending(true);
    try {
      const { error } = await authClient.subscription.restore({ referenceId: orgId, customerType: "organization" });
      if (error) throw error;
      await reload().catch(() => undefined);
      toast.success(done);
    } catch {
      toast.error(copy.actionError);
    } finally {
      setPending(false);
    }
  }

  const notice = subscription?.cancelAt
    ? { text: fill(copy.endsNotice, { date: format.day(subscription.cancelAt) }) + (pix ? copy.endsNoticePix : ""), action: copy.keepTeam, done: copy.keptTeam }
    : next && renewal
      ? { text: fill(copy.switchNotice, { credits: sizeOf(next), date: format.day(renewal) }), action: copy.undo, done: copy.undone }
      : null;
  const renewPrice = (next ?? current)?.priceCents;

  if (free) {
    return (
      <section aria-labelledby="billing-plan" className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 id="billing-plan" className="text-sm font-medium text-muted-foreground">{copy.plan}</h2>
        <div className="flex flex-col gap-1">
          {teamTrial ? <TeamTrialSummary format={format} trial={teamTrial} /> : (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-lg font-semibold">{copy.free}</span>
              <span className="text-sm text-foreground/80 tabular-nums">{money(0)}</span>
            </div>
          )}
          {!teamTrial && starterMicros && (
            <p className="text-2sm leading-normal text-muted-foreground">
              {fill(copy.ruleFree, { credits: format.credits(starterMicros) })}
            </p>
          )}
        </div>
        {selectedFreePlan ? (
          <div className="flex flex-col gap-3 border-t border-border pt-4">
            <PlanSelection orgId={orgId} format={format} data={data} pix={pix} waiting={waiting}
              target={selectedFreePlan.name} onTarget={onTarget} freeMicros={freeMicros} />
          </div>
        ) : null}
        {waiting ? <p role="status" className="text-2sm text-muted-foreground">{copy.updating}</p> : null}
      </section>
    );
  }

  return (
    <section aria-labelledby="billing-plan" className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-4 sm:p-5">
      <h2 id="billing-plan" className="text-sm font-medium text-muted-foreground">{copy.plan}</h2>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-lg font-semibold">{copy.team}</span>
            {current ? (
              <span className="text-sm text-foreground/80 tabular-nums">
                {fill(copy.perMonth, { price: money(current.priceCents) })}
              </span>
            ) : null}
          </div>
          {current ? (
            <span className="text-sm text-muted-foreground tabular-nums">
              {fill(copy.creditsPerMonth, { credits: sizeOf(current) })}
            </span>
          ) : subscription?.plan ? (
            <span className="text-sm text-muted-foreground">{subscription.plan}</span>
          ) : null}
        </div>
        {data.plans.length ? (
          <Button
            variant="outline"
            disabled={pending || waiting || !changeable}
            onClick={() => {
              const initial = defaultChangePlan(data.plans, current);
              if (initial) onChange(initial.name);
            }}
          >
            {copy.changePlan}
          </Button>
        ) : null}
      </div>
      {waiting ? <p role="status" className="text-2sm text-muted-foreground">{copy.updating}</p> : null}
      {hint && subscription?.periodStart ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-primary/5 px-3 py-2 text-2sm text-foreground">
          <span className="flex-[1_1_220px]">
            {fill(copy.hint, {
              date: format.day(subscription.periodStart), paid: whole(hint.paidMinor), credits: format.credits(hint.usedMicros),
              size: sizeOf(hint.plan), cost: whole(hint.costMinor),
            })}
          </span>
          <button type="button" className="text-2sm font-medium text-primary underline underline-offset-[3px] hover:text-primary-hover" onClick={() => onChange(hint.plan.name)}>
            {fill(copy.hintAction, { size: sizeOf(hint.plan) })}
          </button>
        </div>
      ) : null}
      {notice ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-muted px-3 py-2 text-2sm text-foreground/80">
          <span className="flex-[1_1_220px]">{notice.text}</span>
          <button type="button" disabled={pending} className="text-2sm font-medium text-foreground underline underline-offset-[3px] disabled:opacity-50" onClick={() => void restore(notice.done)}>
            {notice.action}
          </button>
        </div>
      ) : null}
      <div className="mt-auto flex flex-col gap-2 text-2sm text-muted-foreground">
        <span>{copy.ruleTeam}</span>
        {subscription && renewal ? (
          <span className="mt-2 flex items-center gap-2 border-t border-border pt-4 text-foreground/80">
            {pix ? <QrCode className="size-4 shrink-0" aria-hidden /> : <CreditCard className="size-4 shrink-0" aria-hidden />}
            <span className="min-w-0 flex-1">
              {fill(subscription.cancelAt ? copy.endsOn : copy.renews, { date: format.day(subscription.cancelAt ?? renewal) })}
              {" · "}
              <span className="whitespace-nowrap">
                {pix ? copy.pixAutomatico : data.card ? fill(copy.cardDigits, { brand: capitalize(data.card.brand), last4: data.card.last4 }) : copy.cardFallback}
              </span>
            </span>
            <button type="button" disabled={pending} className="font-medium text-foreground underline-offset-[3px] hover:underline disabled:opacity-50" onClick={() => void run(() => openBillingPortal(orgId))}>
              {pix ? copy.change : copy.changeCard}
            </button>
          </span>
        ) : null}
        {pix && subscription && renewal && !subscription.cancelAt && renewPrice !== undefined ? (
          <span className="leading-normal">
            {fill(copy.pixLine, { renew: format.day(renewal), charge: format.day(pixChargeDate(renewal)), price: money(renewPrice) })}
          </span>
        ) : null}
        {canCancel(data) ? (
          <button
            type="button" disabled={pending}
            className="self-start text-2sm text-muted-foreground underline underline-offset-[3px] hover:text-foreground disabled:opacity-50"
            onClick={() => void run(() => redirectToStripe(() => authClient.subscription.cancel({ ...reference(orgId), returnUrl: "/billing" })))}
          >
            {copy.cancelPlan}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** New subscriptions go straight to Stripe. Only changes to an existing subscription need a confirmation dialog. */
export function PlanSelection({ onClose, orgId, format, data, pix, target, onTarget, freeMicros, checkout, waiting }: {
  onClose?: () => void; orgId: string; format: BillingFormat; data: StripeBilling;
  pix: boolean; target: string; onTarget: (plan: string) => void; freeMicros?: string;
  checkout?: { offer: string | null }; waiting?: boolean;
}) {
  const { copy, fill, money } = format;
  const [busy, setPending] = useState(false);
  const pending = busy || Boolean(waiting);
  const [openedAt] = useState(Date.now);
  const promotion = usePromotion(orgId, checkout?.offer ?? null, data.currency, format);
  const { quote } = promotion;
  const current = currentPlan(data);
  const subscription = data.subscription;
  const plan = data.plans.find((item) => item.name === target) ?? defaultChangePlan(data.plans, current);
  if (!plan) return null;
  const discounted = promotion.price(plan);
  const blocked = promotion.blocked || Boolean(quote && !discounted);
  const params = new URLSearchParams({ allowance: plan.valueMicros });
  if (promotion.returnOffer !== null) params.set("offer", promotion.returnOffer);
  const returnUrl = checkout || promotion.returnOffer ? `/checkout?${params}` : "/billing";
  const sizeOf = (item: Plan) => format.credits(item.valueMicros);
  const credits = sizeOf(plan);
  const renewal = subscription?.periodEnd;
  if (subscription && (!current || !renewal || !onClose)) return null;
  const isCurrent = Boolean(subscription && plan.name === current?.name);
  const downgrade = Boolean(subscription && current && plan.priceCents < current.priceCents);
  const monthly = fill(copy.fromValue, { price: money(plan.priceCents), credits });

  let title: string, rows: [string, string, boolean][], note: string, cta: string;
  if (!subscription || !current || !renewal) {
    title = copy.teamPlanSize;
    const date = format.day(nextMonth(new Date(openedAt)));
    // Until a code is known to work, the regular price stays where it is, faded, so that nothing below the field jumps.
    rows = discounted ? [
      [fill(copy.creditsPerMonth, { credits }), money(plan.priceCents, true), false],
      [copy.promotionDiscount, `−${money(plan.priceCents - discounted.firstCents, true)}`, false],
      [copy.payNow, money(discounted.firstCents, true), true],
      [copy.renewsRow, quote?.once ? `${date} · ${fill(copy.perMonth, { price: money(plan.priceCents) })}` : fill(copy.renewsValue, { date }), false],
    ] : [
      [copy.creditsAddedNow, credits, false],
      [copy.payNow, money(plan.priceCents, true), true],
      [copy.renewsRow, `${date} · ${fill(copy.perMonth, { price: money(plan.priceCents) })}`, false],
    ];
    // The Pix Automático mandate covers the most expensive plan, so a later upgrade needs no new approval.
    const mandate = data.plans.at(-1)?.priceCents ?? plan.priceCents;
    note = (pix ? fill(copy.startNotePix, { price: money(mandate) }) : "")
      + (freeMicros && BigInt(freeMicros) > BigInt(0) ? fill(copy.startNote, { credits: format.credits(freeMicros) }) : "");
    cta = blocked ? copy.continueToStripe : fill(pix && !discounted ? copy.payWithPix : copy.payAndStart,
      { price: money(discounted?.firstCents ?? plan.priceCents, true) });
  } else if (isCurrent) {
    title = copy.changePlanTitle;
    rows = [
      [copy.currentPlan, monthly, true],
      [copy.renewsRow, format.day(renewal), false],
    ];
    note = copy.currentPlanNote;
    cta = copy.currentPlan;
  } else if (!downgrade) {
    const prorated = proration(current, plan, subscription, openedAt);
    title = fill(copy.switchTitle, { credits });
    rows = [
      [copy.payNow, money(prorated.priceMinor, true), true],
      [copy.creditsAddedNow, format.credits(prorated.creditMicros), false],
      [fill(copy.fromDate, { date: format.day(renewal) }), monthly, false],
    ];
    note = fill(copy.upNote, { days: prorated.days });
    cta = fill(pix ? copy.payWithPix : copy.payAndSwitch, { price: money(prorated.priceMinor, true) });
  } else {
    title = fill(copy.switchTitle, { credits });
    rows = [
      [copy.chargedNow, money(0, true), true],
      [fill(copy.until, { date: format.day(renewal) }), copy.keepCredits, false],
      [fill(copy.fromDate, { date: format.day(renewal) }), monthly, false],
    ];
    note = copy.downNote;
    cta = fill(copy.switchOn, { date: format.day(renewal) });
  }

  async function confirm() {
    if (!plan || isCurrent || pending || blocked) return;
    setPending(true);
    const kind = !subscription ? "subscription" : downgrade ? "downgrade" : "upgrade";
    trackProductEvent("waka_plan_selected", { org_id: orgId, kind, currency: data.currency, amount_band: amountBand(plan.priceCents / 100) });
    let responseHadUrl = false;
    let reason = "unavailable";
    const ok = await redirectToStripe(async () => {
      const result = await authClient.subscription.upgrade({
        ...reference(orgId),
        plan: plan.name,
        ...(quote && discounted && { metadata: {
          promotionCode: quote.code,
          promotionQuote: { id: quote.id, currency: quote.currency, priceCents: plan.priceCents, firstCents: discounted.firstCents },
        } }),
        successUrl: "/billing?checkout=success",
        cancelUrl: returnUrl,
        returnUrl: "/billing",
        scheduleAtPeriodEnd: downgrade,
      });
      responseHadUrl = Boolean(result.data?.url);
      if (responseHadUrl && returnUrl !== "/billing") window.history.replaceState(null, "", returnUrl);
      if (result.error?.code === "PROMOTION_ALREADY_USED") reason = "promotion_used";
      else if (result.error?.code === "PROMOTION_INVALID") reason = "promotion_invalid";
      // Only Stripe knows the customer's earlier payments, so this refusal comes after the quote, with Stripe's own code.
      else if (result.error?.code === "promotion_code_customer_not_first_time") reason = "promotion_first_time";
      else if (result.error) reason = result.error.status >= 400 && result.error.status < 500 ? "rejected" : "unavailable";
      else reason = "no_redirect";
      return result;
    });
    if (!ok) {
      if (!responseHadUrl && kind !== "downgrade") {
        trackProductEvent("waka_checkout_failed", { org_id: orgId, kind, phase: "request", reason });
      }
      setPending(false);
      if (reason === "promotion_used") promotion.reject("used");
      else if (reason === "promotion_invalid") promotion.reject("invalid");
      else if (reason === "promotion_first_time") promotion.reject("first_time");
      else toast.error(copy.actionError);
    }
  }

  const options = (
    <BillingOptionGrid
      layout={checkout ? "list" : "grid"}
      label={subscription ? copy.creditsEachMonth : copy.teamPlanSize}
      value={plan.name}
      disabled={pending}
      onValueChange={onTarget}
      options={data.plans.map((item) => {
        const price = promotion.price(item);
        return {
          value: item.name,
          primary: money(price?.firstCents ?? item.priceCents),
          primarySuffix: price ? ` ${copy.firstMonth}` : copy.perMonthShort,
          regular: price && money(item.priceCents),
          secondary: fill(copy.creditsTotal, { credits: sizeOf(item) }),
          badge: subscription && item.name === current?.name ? copy.currentPlan : undefined,
          disabled: Boolean(quote && !price),
        };
      })}
    />
  );
  const sales = data.salesUrl && (
    <a href={data.salesUrl} target="_blank" rel="noopener noreferrer"
      className="self-start text-2sm text-muted-foreground underline underline-offset-[3px] hover:text-foreground">
      {copy.contactSales}
    </a>
  );
  const summary = rows.length > 0 && (
    <dl aria-live="polite" aria-busy={promotion.checking || undefined} className={cn("flex flex-col text-sm transition-opacity", checkout ? "gap-3" : "gap-2 border-y border-border py-4", blocked && "opacity-40")}>
      {rows.map(([label, value, strong]) => (
        <div key={label} className={`flex items-baseline justify-between gap-3 ${checkout && strong ? "border-t border-border pt-4 pb-1" : ""}`}>
          <dt className={strong && !subscription ? "font-semibold" : "text-muted-foreground"}>{label}</dt>
          <dd className={`text-right tabular-nums ${strong ? "font-semibold" : ""} ${strong && !subscription ? checkout ? "text-3xl leading-none tracking-tight" : "text-lg" : ""} ${label === copy.promotionDiscount ? "text-primary" : ""}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
  const details = note && <p className="text-2sm text-muted-foreground">{note}</p>;
  const amountOff = discounted ? money(plan.priceCents - discounted.firstCents) : undefined;
  const field = promotion.field(pending, checkout && amountOff ? quote?.once ? fill(copy.firstMonthOff, { price: amountOff }) : `${copy.promotionDiscount} ${amountOff}` : undefined);
  const mismatch = quote && !discounted && <p role="alert" className="text-2sm text-destructive">{copy.promotionPlan}</p>;
  const pay = (
    <Button size={checkout ? "lg" : "default"} className={cn("w-full", checkout && "h-11")} disabled={pending || blocked} onClick={() => void confirm()}>
      {cta}<ArrowRight aria-hidden />
    </Button>
  );
  if (!subscription && checkout) return (
    <div className="grid items-start gap-5 md:grid-cols-[1.1fr_1fr] md:gap-10">
      <div className="flex min-w-0 flex-col items-start gap-5 md:gap-6">
        <AuthTitle>{copy.upgradeToTeam}</AuthTitle>
        <OfferTeam disabled={pending} onSwitching={setPending} returnUrl={returnUrl} />
        <div className="w-full">{options}</div>
        {sales}
      </div>
      {/* The bill is a coupon: the offer is its stub, torn from the total along the notched line. */}
      <section aria-label={copy.payNow} className="min-w-0 rounded-xl border border-border bg-card">
        <div className={`rounded-t-xl px-5 py-4 sm:px-6 ${discounted ? "bg-primary/5" : ""}`}>{field}{mismatch}</div>
        <div aria-hidden className={`relative border-t ${discounted ? "border-dashed border-input" : "border-divider-subtle"}`}>
          {discounted && <><span className="absolute -top-2 -left-px h-4 w-2 rounded-r-full border border-l-0 border-border bg-background" />
          <span className="absolute -top-2 -right-px h-4 w-2 rounded-l-full border border-r-0 border-border bg-background" /></>}
        </div>
        <div className="flex flex-col gap-5 p-5 sm:p-6">
          {promotion.checking ? <Skeleton className="h-36 w-full" /> : summary}
          {pix && details}
          {pay}
          {!pix && details}
        </div>
      </section>
    </div>
  );
  if (!subscription) return (
    <div className="grid gap-4">
      {field}
      {mismatch}
      <span className="-mb-2 text-sm font-medium">{title}</span>
      {options}
      {sales}
      {summary}
      {pix && details}
      {pay}
      {!pix && details}
    </div>
  );
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose?.(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto p-5 sm:max-w-[460px] sm:p-6">
        <DialogHeader className="pr-8">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {options}
        {sales}
        {summary}
        {details}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>{copy.cancel}</Button>
          <Button disabled={pending || isCurrent} onClick={() => void confirm()}>{cta}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Members see the plan read-only: its price and credits a month when the catalog answered, and when it renews or ends. */
export function MemberPlanCard({ format, subscription }: { format: BillingFormat; subscription: NonNullable<BillingReport["subscription"]> }) {
  const { copy, fill, money } = format;
  const { price, cancelAt, periodEnd } = subscription;
  const end = cancelAt ?? periodEnd;
  return (
    <section aria-labelledby="billing-plan" className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-4 sm:p-5">
      <h2 id="billing-plan" className="text-sm font-medium text-muted-foreground">{copy.plan}</h2>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-lg font-semibold">{copy.team}</span>
        {price ? <span className="text-sm text-foreground/80 tabular-nums">{fill(copy.perMonth, { price: money(price.priceCents) })}</span> : null}
      </div>
      <span className="text-sm text-foreground/80">
        {format.sentences(
          price && fill(copy.memberCredits, { credits: format.credits(price.valueMicros) }),
          end && fill(cancelAt ? copy.memberEnds : copy.memberRenews, { date: format.day(end) }),
        )}
      </span>
      <span className="mt-auto text-2sm text-muted-foreground">{copy.ruleMember}</span>
    </section>
  );
}
