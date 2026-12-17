"use client";

import { Fragment, useState } from "react";
import { CreditCard, QrCode, TicketPercent } from "lucide-react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth/client";
import type { BillingReport } from "@/lib/api/billing";
import { applyOrgPromoCode } from "@/lib/api/real-client";
import { canCancel, currentPlan, defaultChangePlan, defaultUpgradePlan, nextMonth, pixChargeDate, planHint, proration, scheduledPlan, type Plan, type StripeBilling } from "@/lib/billing-model";
import { capitalize, type BillingFormat } from "./billing-format";
import { BillingOptionGrid } from "./billing-option-grid";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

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

export function PlanCard({ orgId, starterMicros, format, data, pix, waiting, reload, target, onTarget, onChange }: {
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
      <section aria-labelledby="billing-plan" className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-col gap-2">
          <h2 id="billing-plan" className="text-sm font-medium text-muted-foreground">{copy.plan}</h2>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-xl font-semibold">{copy.free}</span>
            <span className="text-sm text-foreground/80 tabular-nums">{money(0)}</span>
          </div>
          {starterMicros && (
            <p className="text-[13px] leading-normal text-muted-foreground">
              {fill(copy.ruleFree, { credits: format.credits(starterMicros) })}
            </p>
          )}
        </div>
        {data.plans.length ? (
          <div className="flex flex-col gap-3 border-t border-border pt-4">
            <span className="text-sm font-medium text-foreground">{copy.teamPlanSize}</span>
            <BillingOptionGrid
              label={copy.teamPlanSize}
              value={selectedFreePlan?.name ?? ""}
              disabled={pending || waiting}
              onValueChange={onTarget}
              options={data.plans.map((plan) => ({
                value: plan.name,
                primary: money(plan.priceCents),
                primarySuffix: copy.perMonthShort,
                secondary: fill(copy.creditsTotal, { credits: sizeOf(plan) }),
              }))}
            />
            <Button
              size="lg"
              className="w-full"
              disabled={pending || waiting || !selectedFreePlan}
              onClick={() => { if (selectedFreePlan) onChange(selectedFreePlan.name); }}
            >
              {selectedFreePlan
                ? fill(copy.upgradeToTeamWithPrice, { price: money(selectedFreePlan.priceCents) })
                : copy.upgradeToTeam}
            </Button>
            {data.salesUrl ? (
              <a
                href={data.salesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="self-start text-[13px] text-muted-foreground underline underline-offset-[3px] transition-colors hover:text-foreground"
              >
                {copy.contactSales}
              </a>
            ) : null}
          </div>
        ) : null}
        {waiting ? <p role="status" className="text-[13px] text-muted-foreground">{copy.updating}</p> : null}
      </section>
    );
  }

  return (
    <section aria-labelledby="billing-plan" className="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-5">
      <h2 id="billing-plan" className="text-sm font-medium text-muted-foreground">{copy.plan}</h2>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <span className="text-xl font-semibold">{copy.team}</span>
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
      {waiting ? <p role="status" className="text-[13px] text-muted-foreground">{copy.updating}</p> : null}
      {hint && subscription?.periodStart ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-primary/5 px-3 py-2.5 text-[13px] text-foreground">
          <span className="flex-[1_1_220px]">
            {fill(copy.hint, {
              date: format.day(subscription.periodStart), paid: whole(hint.paidMinor), credits: format.credits(hint.usedMicros),
              size: sizeOf(hint.plan), cost: whole(hint.costMinor),
            })}
          </span>
          <button type="button" className="text-[13px] font-medium text-primary underline underline-offset-[3px] hover:text-primary-hover" onClick={() => onChange(hint.plan.name)}>
            {fill(copy.hintAction, { size: sizeOf(hint.plan) })}
          </button>
        </div>
      ) : null}
      {notice ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-muted px-3 py-2.5 text-[13px] text-foreground/80">
          <span className="flex-[1_1_220px]">{notice.text}</span>
          <button type="button" disabled={pending} className="text-[13px] font-medium text-foreground underline underline-offset-[3px] disabled:opacity-50" onClick={() => void restore(notice.done)}>
            {notice.action}
          </button>
        </div>
      ) : null}
      <PlanPromoCode orgId={orgId} format={format} discount={data.discount} available={changeable && !waiting} reload={reload} />
      <div className="mt-auto flex flex-col gap-1.5 text-[13px] text-muted-foreground">
        <span>{copy.ruleTeam}</span>
        {subscription && renewal ? (
          <span className="flex items-center gap-2 border-t border-border pt-3 text-foreground/80">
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
            className="self-start text-[13px] text-muted-foreground underline underline-offset-[3px] hover:text-foreground disabled:opacity-50"
            onClick={() => void run(() => redirectToStripe(() => authClient.subscription.cancel({ ...reference(orgId), returnUrl: "/billing" })))}
          >
            {copy.cancelPlan}
          </button>
        ) : null}
      </div>
    </section>
  );
}

const PROMO_ERRORS = {
  invalid_promo_code: "promoInvalid", promo_code_not_eligible: "promoNotEligible", discount_active: "promoDiscountActive", rate_limited: "promoRateLimited",
} as const;

/** The plan's discount; without one, a promo code field while the plan can change. */
function PlanPromoCode({ orgId, format, discount, available, reload }: {
  orgId: string; format: BillingFormat; discount: StripeBilling["discount"]; available: boolean; reload: () => Promise<unknown>;
}) {
  const { copy, fill, money } = format;
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function apply() {
    setPending(true);
    setError(null);
    const { status, body } = await applyOrgPromoCode(orgId, code.trim());
    if (status === 200) {
      await reload().catch(() => undefined);
      toast.success(copy.promoApplied);
      setOpen(false);
      setCode("");
    } else {
      const key = PROMO_ERRORS[body.error as keyof typeof PROMO_ERRORS];
      setError(key ? copy[key] : copy.actionError);
    }
    setPending(false);
  }

  if (discount) {
    const percent = new Intl.NumberFormat(format.locale, { style: "percent", maximumFractionDigits: 2 });
    const off = discount.percentOff !== null ? fill(copy.percentOff, { percent: percent.format(discount.percentOff / 100) })
      : discount.amountOff !== null ? fill(copy.amountOff, { amount: money(discount.amountOff) }) : null;
    const until = discount.once ? copy.discountOnce : discount.end ? fill(copy.discountUntil, { date: format.day(discount.end) }) : null;
    const parts = [discount.code ? fill(copy.discountCode, { code: discount.code }) : copy.discount, off, until].filter((part) => part !== null);
    return (
      <p className="flex items-center gap-2 text-[13px] text-foreground/80">
        <TicketPercent className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0">
          {parts.map((part, index) => (
            <Fragment key={part}>{index ? " · " : null}<span className="whitespace-nowrap">{part}</span></Fragment>
          ))}
        </span>
      </p>
    );
  }
  if (!available) return null;
  if (!open) {
    return (
      <button
        type="button"
        className="self-start text-[13px] text-muted-foreground underline underline-offset-[3px] hover:text-foreground"
        onClick={() => setOpen(true)}
      >
        {copy.promoAdd}
      </button>
    );
  }
  return (
    <form className="flex flex-col gap-1.5" onSubmit={(event) => { event.preventDefault(); void apply(); }}>
      <div className="flex gap-2">
        <Input
          aria-label={copy.promoLabel} placeholder={copy.promoLabel} value={code} maxLength={100} autoFocus
          autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={pending} aria-invalid={error ? true : undefined}
          onChange={(event) => { setCode(event.target.value); setError(null); }}
        />
        <Button type="submit" variant="outline" disabled={pending || !code.trim()}>{copy.promoApply}</Button>
      </div>
      {error ? <p role="alert" className="text-[13px] text-destructive">{error}</p> : null}
    </form>
  );
}

/** Start Team, or switch its size: an upgrade starts now (prorated), a downgrade at the renewal. */
/** `openedAt` is when the admin opened it: the prorated estimate and the first renewal count from then. */
export function PlanDialog({ open, onOpenChange, orgId, format, data, pix, target, onTarget, freeMicros, openedAt }: {
  open: boolean; onOpenChange: (open: boolean) => void; orgId: string; format: BillingFormat; data: StripeBilling;
  pix: boolean; target: string; onTarget: (plan: string) => void; freeMicros: string; openedAt: number;
}) {
  const { copy, fill, money } = format;
  const [pending, setPending] = useState(false);
  const current = currentPlan(data);
  const subscription = data.subscription;
  const plan = data.plans.find((item) => item.name === target) ?? defaultChangePlan(data.plans, current);
  if (!plan) return null;
  const sizeOf = (item: Plan) => format.credits(item.valueMicros);
  const credits = sizeOf(plan);
  const renewal = subscription?.periodEnd;
  const isFreeStart = !subscription || !current || !renewal;
  const isCurrent = Boolean(!isFreeStart && plan.name === current.name);
  const downgrade = Boolean(!isFreeStart && plan.priceCents < current.priceCents);
  const monthly = fill(copy.fromValue, { price: money(plan.priceCents), credits });

  let title: string, rows: [string, string, boolean][], note: string, cta: string;
  if (isFreeStart) {
    title = fill(copy.startTitle, { credits });
    rows = [
      [copy.payNow, money(plan.priceCents, true), true],
      [copy.creditsAddedNow, credits, false],
      [copy.renewsRow, fill(copy.renewsValue, { date: format.day(nextMonth(new Date(openedAt))) }), false],
    ];
    // The Pix Automático mandate covers the most expensive plan, so a later upgrade needs no new approval.
    const mandate = data.plans.at(-1)?.priceCents ?? plan.priceCents;
    note = (pix ? fill(copy.startNotePix, { price: money(mandate) }) : "")
      + (BigInt(freeMicros) > BigInt(0) ? fill(copy.startNote, { credits: format.credits(freeMicros) }) : "");
    cta = fill(pix ? copy.payWithPix : copy.payAndStart, { price: money(plan.priceCents, true) });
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
    if (!plan || isCurrent) return;
    setPending(true);
    const ok = await redirectToStripe(() => authClient.subscription.upgrade({
      ...reference(orgId),
      plan: plan.name,
      successUrl: "/billing?checkout=success",
      cancelUrl: "/billing",
      returnUrl: "/billing",
      scheduleAtPeriodEnd: downgrade,
    }));
    if (!ok) {
      setPending(false);
      toast.error(copy.actionError);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:max-w-[460px] sm:p-6">
        <DialogHeader className="pr-8">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {data.plans.length ? (
          <div className="flex flex-col gap-2">
            <BillingOptionGrid
              label={isFreeStart ? copy.teamPlanSize : copy.creditsEachMonth}
              value={plan.name}
              disabled={pending}
              onValueChange={onTarget}
              options={data.plans.map((item) => ({
                value: item.name,
                primary: money(item.priceCents),
                primarySuffix: copy.perMonthShort,
                secondary: fill(copy.creditsTotal, { credits: sizeOf(item) }),
                badge: !isFreeStart && item.name === current?.name ? copy.currentPlan : undefined,
              }))}
            />
            {data.salesUrl ? (
              <a
                href={data.salesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="self-start text-[13px] text-muted-foreground underline underline-offset-[3px] transition-colors hover:text-foreground"
              >
                {copy.contactSales}
              </a>
            ) : null}
          </div>
        ) : null}
        <dl className="flex flex-col gap-2 border-y border-border py-3 text-sm">
          {rows.map(([label, value, strong]) => (
            <div key={label} className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className={strong ? "text-right font-semibold tabular-nums" : "text-right tabular-nums"}>{value}</dd>
            </div>
          ))}
        </dl>
        {note ? <p className="text-[13px] text-muted-foreground">{note}</p> : null}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>{copy.cancel}</Button>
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
    <section aria-labelledby="billing-plan" className="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-5">
      <h2 id="billing-plan" className="text-sm font-medium text-muted-foreground">{copy.plan}</h2>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xl font-semibold">{copy.team}</span>
        {price ? <span className="text-sm text-foreground/80 tabular-nums">{fill(copy.perMonth, { price: money(price.priceCents) })}</span> : null}
      </div>
      <span className="text-sm text-foreground/80">
        {format.sentences(
          price && fill(copy.memberCredits, { credits: format.credits(price.valueMicros) }),
          end && fill(cancelAt ? copy.memberEnds : copy.memberRenews, { date: format.day(end) }),
        )}
      </span>
      <span className="mt-auto text-[13px] text-muted-foreground">{copy.ruleMember}</span>
    </section>
  );
}
