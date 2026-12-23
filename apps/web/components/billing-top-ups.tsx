"use client";

import { useRef, useState } from "react";
import { CreditCard, QrCode } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { trackProductEvent } from "@/lib/analytics/product-client";
import { amountBand } from "@/lib/billing/amount-band";
import { buyOrgTopUp, saveOrgAutoTopUp } from "@/lib/api/real-client";
import {
  creditsToMicros, currentPlan, defaultAutoTopUpChoices, LIMIT_UNITS, MICROS_PER_MINOR, minorOf, packRates, savedAutoTopUpLimit, syncAutoTopUp, THRESHOLD_CREDITS, withSaved,
  type AutoTopUpChoices, type Pack, type StripeBilling,
} from "@/lib/billing-model";
import { capitalize, type BillingFormat } from "./billing-format";
import { BillingOptionGrid } from "./billing-option-grid";
import { openBillingPortal } from "./billing-plan";
import { BillingSelect } from "./billing-select";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Switch } from "./ui/switch";

/** Whole currency units (a limit choice) as micro-units of the currency. */
const unitsToMicros = (units: number) => String(units * 100 * MICROS_PER_MINOR);

export function TopUpDialog({ open, onOpenChange, orgId, format, data, packs: initialPacks, pix, balanceMicros, reload }: {
  open: boolean; onOpenChange: (open: boolean) => void; orgId: string; format: BillingFormat; data: StripeBilling;
  packs: Pack[]; pix: boolean; balanceMicros: string; reload: () => Promise<unknown>;
}) {
  const { copy, fill, money } = format;
  const [packs] = useState(initialPacks);
  const [picked, setPicked] = useState(Math.min(1, packs.length - 1));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<string | null>(null);
  const pack = packs[picked] ?? packs[0]!;
  const rates = packRates(packs, data.plans, format.creditUsd);

  async function pay() {
    setPending(true);
    setError(null);
    trackProductEvent("waka_plan_selected", { org_id: orgId, kind: "top_up", currency: data.currency, amount_band: amountBand(pack.priceCents / 100) });
    request.current ??= crypto.randomUUID();
    const { status, body } = await buyOrgTopUp(orgId, pack.amountMicros, pack.priceId, request.current);
    if (status === 200 && body.status === "requires_action" && typeof body.url === "string") {
      window.location.assign(body.url);
      return;
    }
    if (status !== 200) {
      trackProductEvent("waka_checkout_failed", {
        org_id: orgId, kind: "top_up", phase: "request", reason: status >= 400 && status < 500 ? "rejected" : "unavailable",
      });
    }
    if (status === 409 && body.error === "price_changed") {
      toast.error(copy.priceChanged);
      onOpenChange(false);
      await reload().catch(() => undefined);
      setPending(false);
      return;
    }
    setPending(false);
    if (status !== 200 || body.status !== "paid") {
      setError(copy.topUpError);
      return;
    }
    onOpenChange(false);
    toast.success(fill(copy.added, { credits: format.credits(pack.amountMicros) }));
    void reload().catch(() => undefined);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) { setError(null); onOpenChange(next); } }}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader className="pr-8">
          <DialogTitle>{copy.topUpTitle}</DialogTitle>
        </DialogHeader>
        <BillingOptionGrid
          label={copy.credits}
          value={pack.priceId}
          disabled={pending}
          align="center"
          className={packs.length === 3 ? "grid-cols-3" : packs.length >= 4 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2"}
          onValueChange={(priceId) => {
            const nextIndex = packs.findIndex((item) => item.priceId === priceId);
            if (nextIndex >= 0 && nextIndex !== picked) {
              request.current = null;
              setPicked(nextIndex);
              setError(null);
            }
          }}
          options={packs.map((item) => ({
            value: item.priceId,
            primary: format.credits(item.amountMicros),
            secondary: money(item.priceCents),
          }))}
        />
        {rates.topUp !== null && rates.plan !== null ? (
          <p className="text-[13px] text-muted-foreground">{fill(copy.rates, { topUp: money(rates.topUp), plan: money(rates.plan) })}</p>
        ) : null}
        <dl className="flex flex-col gap-2 border-y border-border py-3 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{copy.afterTopUp}</dt>
            <dd className="tabular-nums">{format.credits((BigInt(balanceMicros) + BigInt(pack.amountMicros)).toString())}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{copy.payNow}</dt>
            <dd className="font-semibold tabular-nums">{money(pack.priceCents, true)}</dd>
          </div>
        </dl>
        <div className="flex min-h-11 items-center gap-2.5 bg-muted px-3 py-2 text-sm text-foreground/80">
          {pix ? <QrCode className="size-4 shrink-0" aria-hidden /> : <CreditCard className="size-4 shrink-0" aria-hidden />}
          <span className="flex flex-1 flex-col gap-0.5">
            <span>{pix ? copy.pix : data.card ? fill(copy.cardDigits, { brand: capitalize(data.card.brand), last4: data.card.last4 }) : copy.cardFallback}</span>
            {pix ? <span className="text-xs text-muted-foreground">{copy.pixSub}</span> : null}
          </span>
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>{copy.cancel}</Button>
          <Button disabled={pending} onClick={() => void pay()}>{fill(pix ? copy.payPix : copy.pay, { amount: money(pack.priceCents) })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Apply changes to the displayed switch and budget only after the server confirms the write. */
export async function saveAutoTopUpChoices(
  orgId: string, next: AutoTopUpChoices, reminderLimit: string | null, apply: (choices: AutoTopUpChoices) => void,
) {
  const { status, body } = await saveOrgAutoTopUp(orgId, next.on ? {
    mode: reminderLimit === null ? "card" : "reminder", amountMicros: next.amount,
    thresholdMicros: next.threshold, periodLimitMicros: reminderLimit ?? next.limit,
  } : { off: true });
  if (status !== 200) {
    if (body.error === "threshold_at_least_pack") return "threshold";
    return body.error === "monthly_limit_below_pack" ? "limit" : "save";
  }
  apply(next);
  return null;
}

/**
 * Card teams: automatic top-up with a per-period limit. Pix teams: a reminder with a Pix code. Free teams: locked.
 * During an unpaid renewal the saved settings stay on show, disabled: the API accepts changes once the plan is paid.
 */
export function AutoTopUpSection({ orgId, format, data, pix, reload, creditUsd }: {
  orgId: string; format: BillingFormat; data: StripeBilling; pix: boolean; reload: () => Promise<unknown>; creditUsd: string;
}) {
  const { copy, fill, money } = format;
  const auto = data.autoTopUp;
  const reminder = auto ? auto.mode === "reminder" : pix;
  const title = reminder ? copy.reminderTitle : copy.autoTitle;
  const packs = auto?.packs ?? [];
  const saved = auto?.settings ?? null;
  const [choices, setChoices] = useState(() => syncAutoTopUp(
    defaultAutoTopUpChoices(currentPlan(data), packs, creditUsd, auto?.maxPeriodLimitMicros ?? "0"), null, saved,
  ));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"threshold" | "limit" | "save" | null>(null);
  // Follow the saved settings when a save or another admin changes them, keeping the last saved choices when they turn off.
  const [synced, setSynced] = useState(saved);
  if (JSON.stringify(saved) !== JSON.stringify(synced)) {
    setSynced(saved);
    setChoices(syncAutoTopUp(choices, synced, saved));
    setError(null);
  }
  const { on, threshold, amount, limit } = choices;
  const pack = packs.find((item) => item.amountMicros === amount);
  const renewal = data.subscription?.periodEnd;
  const locked = pending || data.subscription?.status !== "active";

  const belowPack = Boolean(pack && !reminder && minorOf(limit) < pack.priceCents);
  const invalidThreshold = Boolean(pack && BigInt(threshold) >= BigInt(pack.amountMicros)) || error === "threshold";

  async function save(next: AutoTopUpChoices) {
    const nextPack = packs.find((item) => item.amountMicros === next.amount);
    if (next.on && nextPack && BigInt(next.threshold) >= BigInt(nextPack.amountMicros)) {
      setError("threshold");
      return;
    }
    if (next.on && nextPack && !reminder && minorOf(next.limit) < nextPack.priceCents) {
      setError("limit");
      return;
    }
    setError(null);
    if (!next.on && !choices.on) return;
    setPending(true);
    try {
      const reminderLimit = reminder ? saved?.periodLimitMicros ?? auto!.maxPeriodLimitMicros : null;
      const failure = await saveAutoTopUpChoices(orgId, next, reminderLimit, setChoices);
      setError(failure);
    } catch {
      setError("save");
    } finally {
      // A lost response can hide a successful write. Read back the authoritative settings.
      await reload().catch(() => undefined);
      setPending(false);
    }
  }

  function change(patch: Partial<AutoTopUpChoices>) {
    const next = { ...choices, ...patch };
    // Keep the last confirmed switch and budget on screen until the server accepts the change.
    if (next.on || patch.on === false) void save(next);
    else setChoices(next);
  }

  const thresholdOptions = THRESHOLD_CREDITS.map(credits => creditsToMicros(credits, creditUsd))
    .filter(value => !auto || BigInt(value) <= BigInt(auto.maxThresholdMicros));
  if (pack && !thresholdOptions.some(value => BigInt(value) < BigInt(pack.amountMicros))) thresholdOptions.unshift("0");
  const thresholds = withSaved(thresholdOptions, threshold, (a, b) => Number(a) - Number(b));
  const limits = withSaved(LIMIT_UNITS.map(unitsToMicros), limit, (a, b) => Number(a) - Number(b))
    .filter((value) => !auto || Number(value) <= Number(auto.maxPeriodLimitMicros));
  // The bar shows the saved limit: a choice the page refused is not the limit.
  const state = savedAutoTopUpLimit(auto);
  const capLine = !on || !saved ? copy.autoOff
    : state?.capped ? fill(copy.limitReached, { spent: money(state.spent), limit: money(state.limit), date: renewal ? format.day(renewal) : "" })
      : fill(copy.limitSpent, { spent: money(state?.spent ?? 0), limit: money(state?.limit ?? 0), date: renewal ? format.day(renewal) : "" });

  return (
    <section aria-labelledby="billing-auto" className="flex flex-col gap-3.5 rounded-xl border border-border bg-card p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 id="billing-auto" className="scroll-mt-16 text-sm font-medium text-muted-foreground">{title}</h2>
        <Switch
          aria-labelledby="billing-auto" checked={on && Boolean(auto)} disabled={!auto || locked || (!on && !pack)}
          onCheckedChange={(checked) => change({ on: checked })}
        />
      </div>
      {!auto ? (
        <p className="text-sm text-muted-foreground">{reminder ? copy.lockedReminder : copy.lockedAuto}</p>
      ) : (
        <>
          <div className={cn("flex flex-col gap-3.5", !on && "opacity-45")}>
            <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
              <span>{copy.whenBelow}</span>
              <BillingSelect
                label={copy.thresholdLabel} className="h-[38px] w-[116px]" value={threshold} disabled={locked}
                invalid={invalidThreshold} describedBy={invalidThreshold ? "billing-threshold-error" : undefined}
                onCommit={(value) => change({ threshold: value })}
                options={thresholds.map((value) => ({ value, label: format.credits(value) }))}
              />
              <span>{reminder ? copy.verbPix : copy.verbBuy}</span>
              <BillingSelect
                label={copy.packLabel} className="h-[38px] w-[240px] max-w-full" value={pack?.amountMicros ?? ""} disabled={locked}
                onCommit={(value) => change({ amount: value })}
                options={packs.map((item) => ({
                  value: item.amountMicros, label: fill(copy.packOption, { credits: format.credits(item.amountMicros), price: money(item.priceCents) }),
                }))}
              />
            </div>
            {invalidThreshold ? <p id="billing-threshold-error" role="alert" className="text-[13px] text-destructive">{copy.thresholdError}</p> : null}
            {!reminder ? (
              <>
                <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                  <span>{copy.spendAtMost}</span>
                  <BillingSelect
                    label={copy.limitLabel} className="h-[38px] w-[128px]" value={limit} disabled={locked}
                    invalid={belowPack || error === "limit"} onCommit={(value) => change({ limit: value })}
                    options={limits.map((value) => ({ value, label: money(minorOf(value)) }))}
                  />
                  {copy.limitTail ? <span>{copy.limitTail}</span> : null}
                </div>
                {belowPack || error === "limit" ? (
                  <p role="alert" className="text-[13px] text-destructive">{fill(copy.limitError, { price: money(pack?.priceCents ?? 0) })}</p>
                ) : null}
                <div className="flex flex-col gap-2">
                  <div
                    role="progressbar" aria-label={copy.limitLabel} aria-valuemin={0} aria-valuemax={100}
                    aria-valuenow={on && saved ? state?.percent ?? 0 : 0} aria-valuetext={capLine}
                    className="h-1.5 max-w-[420px] bg-muted"
                  >
                    <span
                      className={cn("block h-full", state?.capped && on && saved ? "bg-warning-dot" : "bg-primary")}
                      style={{ width: `${on && saved ? state?.percent ?? 0 : 0}%` }}
                    />
                  </div>
                  <span className={cn("text-[13px]", state?.capped && on && saved ? "text-warning" : "text-muted-foreground")}>{capLine}</span>
                </div>
              </>
            ) : (
              <span className="text-[13px] text-muted-foreground">{on && saved ? copy.reminderOn : copy.autoOff}</span>
            )}
          </div>
          {error === "save" ? <p role="alert" className="text-[13px] text-destructive">{copy.saveError}</p> : null}
          {reminder ? (
            <p className="border-t border-border pt-3.5 text-[13px] leading-normal text-muted-foreground">
              {copy.pixCardNote}
              <button
                type="button" className="font-medium text-foreground underline underline-offset-[3px]"
                onClick={() => void openBillingPortal(orgId).then((ok) => { if (!ok) toast.error(copy.actionError); })}
              >
                {copy.pixCardLink}
              </button>
              {copy.pixCardEnd}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
