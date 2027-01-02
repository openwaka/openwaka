import assert from "node:assert/strict";
import { it } from "node:test";

import { saveAutoTopUpChoices } from "@/components/billing-top-ups";
import { billingFormat, runwayText } from "@/components/billing-format";
import type { BillingReport } from "./api/billing";
import {
  autoTopUpLimit, canCancel, creditsToMicros, declinedOn, defaultAutoTopUpChoices, defaultChangePlan, defaultUpgradePlan, minorOf, moneyFormatter, nextMonth, packRates, planHint, proration,
  returnSettled, roughly, runwayOf, savedAutoTopUpLimit, scheduledPlan, stripeBilling, syncAutoTopUp, type RunwaySetup, type StripeBilling,
} from "./billing-model";

const PRICE = "0.0025";
// The artboard's BRL catalog: plans of 10,000 to 80,000 credits for R$99 to R$799, packs of 8,000 to 80,000 for R$99 to R$999.
const plans = [[10_000, 9_900, "basic"], [20_000, 19_900, "plus"], [40_000, 39_900, "pro"], [80_000, 79_900, "max"]].map(([credits, priceCents, name]) => ({
  name: String(name), priceCents: Number(priceCents), valueMicros: creditsToMicros(Number(credits), PRICE),
}));
const packs = [[8_000, 9_900], [20_000, 24_900], [40_000, 49_900], [80_000, 99_900]].map(([credits, priceCents]) => ({
  name: String(credits), priceId: "price_" + credits, priceCents: priceCents!, amountMicros: creditsToMicros(credits!, PRICE),
}));

function team(patch: Partial<StripeBilling> = {}, subscription: Partial<NonNullable<StripeBilling["subscription"]>> = {}): StripeBilling {
  return {
    currency: "brl", paymentMethod: "card", card: { brand: "visa", last4: "4242" }, invoices: [], invoiceNextCursor: null,
    topUpPacks: packs, cycleTopUpPaidMicros: "0", cycleTopUpCreditMicros: "0", plans, periodPlanChanged: false,
    subscription: {
      plan: "pro", status: "active", periodStart: "2026-10-28T00:00:00.000Z", periodEnd: "2026-11-28T00:00:00.000Z",
      cancelAt: null, scheduledPlan: null, ...subscription,
    },
    ...patch,
  };
}

it("formats BRL like the artboard: whole prices without cents, charges with cents", () => {
  const money = moneyFormatter("en", "brl");
  assert.equal(money(39_900), "R$399");
  assert.equal(money(39_900, true), "R$399.00");
  assert.equal(money(1_238), "R$12.38");
  assert.equal(moneyFormatter("pt-BR", "brl")(9_900).replace(/\s/g, " "), "R$ 99");
  assert.equal(minorOf("747000000"), 74_700);
});

it("states the catalog rates as about R$12.50 per 1,000 top-up credits and R$10 per 1,000 plan credits", () => {
  assert.deepEqual(packRates(packs, plans, PRICE), { topUp: 1_250, plan: 1_000 });
});

it("suggests a larger plan only when it costs less than this cycle's plan and top-ups", () => {
  // Card, paused: 40,000 plan credits for R$399 and 60,000 top-up credits for R$747.
  const paused = team({ cycleTopUpPaidMicros: "747000000", cycleTopUpCreditMicros: creditsToMicros(60_000, PRICE) });
  const hint = planHint(paused, packs);
  assert.equal(hint?.plan.name, "max");
  assert.equal(hint?.paidMinor, 114_600);
  assert.equal(hint?.usedMicros, creditsToMicros(100_000, PRICE));
  assert.ok(hint!.costMinor < hint!.paidMinor);
  // One small top-up costs less than any larger plan.
  assert.equal(planHint(team({ cycleTopUpPaidMicros: "99000000", cycleTopUpCreditMicros: creditsToMicros(8_000, PRICE) }), packs), null);
  // Nothing bought, a pending cancellation or a scheduled change: no hint.
  assert.equal(planHint(team(), packs), null);
  assert.equal(planHint({ ...paused, subscription: { ...paused.subscription!, cancelAt: "2026-11-28T00:00:00.000Z" } }, packs), null);
  assert.equal(planHint({ ...paused, subscription: { ...paused.subscription!, scheduledPlan: "plus" } }, packs), null);
  // An upgrade earlier in this period restarted the cycle: what was paid before it is no guide.
  assert.equal(planHint({ ...paused, periodPlanChanged: true }, packs), null);
});

it("offers Cancel plan only for a running plan with no pending change", () => {
  assert.equal(canCancel(team()), true);
  assert.equal(canCancel(team({}, { status: "trialing" })), true);
  assert.equal(canCancel(team({}, { status: "past_due" })), false);
  assert.equal(canCancel(team({}, { cancelAt: "2026-11-28T00:00:00.000Z" })), false);
  // Stripe refuses to cancel a subscription its schedule manages: Undo the downgrade first.
  assert.equal(canCancel(team({}, { scheduledPlan: "plus" })), false);
  assert.equal(canCancel({ ...team(), subscription: null }), false);
});

it("builds the admin view from the team's subscription and the Stripe report", () => {
  const { subscription, ...stripe } = team();
  const report = {
    subscription: { plan: "pro", status: "active", periodEnd: subscription!.periodEnd, cancelAt: null },
    stripe: { ...stripe, periodStart: subscription!.periodStart, scheduledPlan: "plus" },
  } as unknown as BillingReport;
  assert.deepEqual(stripeBilling(report), { ...stripe, subscription: { ...subscription, scheduledPlan: "plus" } });
  assert.equal(stripeBilling({ ...report, stripe: undefined }), null);
});

it("estimates an upgrade for the days left in the cycle", () => {
  const data = team();
  const now = Date.parse("2026-11-03T00:00:00.000Z");
  const estimate = proration(plans[2]!, plans[3]!, data.subscription!, now);
  assert.equal(estimate.days, 25);
  assert.equal(estimate.priceMinor, Math.round(40_000 * 25 / 31));
  // R$644.35 for max less R$321.77 for pro, valued at each plan's credits per real.
  assert.equal(estimate.creditMicros, "80645001");
});

it("rounds an upgrade's two proration lines apart, as Stripe charges and the server values them", () => {
  // An hour into a 31-day cycle, from R$99 to R$199: Stripe credits R$98.87 for basic and charges R$198.73 for plus.
  const now = Date.parse("2026-10-28T01:00:00.000Z");
  const estimate = proration(plans[0]!, plans[1]!, team().subscription!, now);
  assert.equal(estimate.priceMinor, 19_873 - 9_887);
  // Rounding the difference once would charge R$99.87.
  assert.equal(Math.round((19_900 - 9_900) * (30 * 24 + 23) / (31 * 24)), 9_987);
  // subscriptionInvoiceValue: 50,000,000 × 19,873 / 19,900 − 25,000,000 × 9,887 / 9,900, rounded once.
  assert.equal(estimate.creditMicros, "24964989");
});

it("reads the scheduled downgrade only when it differs from the current plan", () => {
  assert.equal(scheduledPlan(team({}, { scheduledPlan: "plus" }))?.name, "plus");
  assert.equal(scheduledPlan(team({}, { scheduledPlan: "pro" })), undefined);
  assert.equal(scheduledPlan(team()), undefined);
});

function runwayReport(balance: string, runOutAt: string | null): BillingReport {
  return {
    balanceMicros: balance, periodMicros: "100000000", freeExpiresAt: null, subscription: null,
    breakdown: { rolledOverMicros: "0", planMicros: balance, topUpMicros: "0", freeMicros: "0" },
    runway: { dailyMicros: "5885000", runOutAt }, starter: null, continuing: { own: [], others: 0 },
  };
}
const renewal = "2026-11-28T00:00:00.000Z";
const card = (patch: Partial<Extract<RunwaySetup, { role: "team" }>> = {}): RunwaySetup => ({
  role: "team", pix: false, renewal, topUpOn: false, canTopUp: true, capped: false, ...patch,
});

it("projects the runway from the API's pace and the team's setup", () => {
  const report = runwayReport;
  assert.deepEqual(runwayOf(report("1", null), card()), { kind: "none" });
  assert.equal(runwayOf(report("1", "2026-12-01T00:00:00.000Z"), card({ topUpOn: true })).kind, "pastRenewal");
  // Members read the renewal too.
  assert.deepEqual(runwayOf(report("1", "2026-12-01T00:00:00.000Z"), { role: "member", renewal }), { kind: "pastRenewal", daily: "5885000", renewal });
  const early = "2026-11-10T00:00:00.000Z";
  assert.deepEqual(runwayOf(report("1", early), card({ topUpOn: true })), { kind: "runOut", daily: "5885000", date: early, then: "auto" });
  assert.equal((runwayOf(report("1", early), card({ pix: true, topUpOn: true })) as { then: string }).then, "reminder");
  assert.equal((runwayOf(report("1", early), card({ pix: true })) as { then: string }).then, "pause");
  assert.equal((runwayOf(report("1", early), { role: "free" }) as { then: string }).then, "free");
  assert.equal((runwayOf(report("1", early), { role: "member", renewal }) as { then: null }).then, null);
  // A plan that ends has no renewal to last past.
  assert.equal(runwayOf(report("1", "2026-12-01T00:00:00.000Z"), { role: "member", renewal: null }).kind, "runOut");
  assert.equal(roughly(2_354), 2_350);
  assert.equal(roughly(87.4), 87);
});

it("writes the runway lines of the artboard", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-01T12:00:00Z") });
  // These labels refer to the viewer's calendar days, which can differ from the UTC days.
  const localRenewal = new Date("2026-11-28T12:00:00").toISOString();
  const runOut = new Date("2026-11-10T12:00:00").toISOString();
  const format = billingFormat("en", "brl", PRICE);
  const text = (runwayFor: RunwaySetup, runOutAt: string, threshold?: string) =>
    runwayText(runwayOf(runwayReport(creditsToMicros(30_000, PRICE), runOutAt), runwayFor), format, threshold);
  const pace = "At the last 7 days' pace (about 2,350 credits a day), ";
  assert.equal(text(card({ renewal: localRenewal }), "2027-01-02T12:00:00.000Z"), pace + "these last past the Nov 28 renewal.");
  assert.equal(text({ role: "member", renewal: localRenewal }, "2027-01-02T12:00:00.000Z"), pace + "these last past the Nov 28 renewal.");
  assert.equal(text(card({ topUpOn: true }), runOut), pace + "these run out around Nov 10. Auto top-up refills them.");
  assert.equal(
    text(card({ pix: true, topUpOn: true }), runOut, creditsToMicros(5_000, PRICE)),
    pace + "these run out around Nov 10. Setall sends admins a Pix code when 5,000 are left.",
  );
  assert.equal(text(card(), runOut), pace + "these run out around Nov 10. Then Setall pauses.");
  assert.equal(text({ role: "free" }, runOut), pace + "these run out around Nov 10. Then Setall pauses until you upgrade.");
  // Under one credit a day: no line.
  const slow = { ...runwayReport("1000", runOut), runway: { dailyMicros: "1", runOutAt: runOut } };
  assert.equal(runwayText(runwayOf(slow, card()), format), null);

  t.mock.timers.setTime(Date.parse("2027-01-01T12:00:00Z"));
  assert.equal(text(card({ renewal: localRenewal }), "2027-01-02T12:00:00.000Z"), pace + "these last past the Nov 28, 2026 renewal.");
});

it("names only the actions an admin has when Setall is paused", () => {
  const format = billingFormat("en", "usd", PRICE);
  const paused = (setup: RunwaySetup) => runwayText(runwayOf(runwayReport("0", null), setup), format);
  assert.equal(paused(card({ capped: true })), "Top up, raise the auto top-up limit or move to a larger plan to start Setall again.");
  assert.equal(paused(card()), "Top up or move to a larger plan to start Setall again.");
  // One-time top-ups off.
  assert.equal(paused(card({ canTopUp: false, capped: true })), "Raise the auto top-up limit or move to a larger plan to start Setall again.");
  assert.equal(paused(card({ canTopUp: false })), "Move to a larger plan to start Setall again.");
  assert.equal(paused(card({ pix: true })), "Top up or move to a larger plan to start Setall again.");
  assert.equal(paused({ role: "free" }), "Upgrade to Team to start Setall again.");
  assert.equal(paused({ role: "member", renewal }), "An admin can top up or change the plan to start Setall again.");
  for (const locale of ["zh", "pt-BR"] as const) {
    const copy = billingFormat(locale, "usd", PRICE).copy;
    assert.ok(copy.restartLimit && copy.restartPlan && copy.restartTopUp && copy.restartTopUpLimit);
  }
});

it("writes times in 24-hour format in every language", () => {
  const at = new Date(2026, 10, 2, 14, 5);
  for (const locale of ["en", "zh", "pt-BR"] as const) assert.equal(billingFormat(locale, "usd", PRICE).time(at), "14:05");
});

it("pauses auto top-up when the next pack would pass the billing-period limit", () => {
  const pack = packs[1]!;
  assert.deepEqual(autoTopUpLimit("747000000", "750000000", pack), { spent: 74_700, limit: 75_000, capped: true, percent: 100 });
  assert.deepEqual(autoTopUpLimit("249000000", "750000000", pack), { spent: 24_900, limit: 75_000, capped: false, percent: 33 });
  assert.equal(autoTopUpLimit("0", "100000000", pack).capped, true);
});

it("preselects the requested credit allowance only if available in the local catalog", () => {
  assert.equal(defaultUpgradePlan(plans, creditsToMicros(80_000, PRICE)), plans[3]);
  assert.equal(defaultUpgradePlan(plans, creditsToMicros(400_000, PRICE)), plans[0]);
  assert.equal(defaultUpgradePlan([], creditsToMicros(40_000, PRICE)), undefined);
});

it("defaults the upgrade to 40k when offered, otherwise the first available plan", () => {
  const featured = { ...plans[2]!, name: "40k" };
  assert.equal(defaultUpgradePlan([...plans, featured]), featured);
  assert.equal(defaultUpgradePlan(plans), plans[0]);
  assert.equal(defaultUpgradePlan([]), undefined);
});

it("preselects the next larger plan on Change plan, or the next smaller one from the largest tier", () => {
  assert.equal(defaultChangePlan(plans, plans[0]), plans[1]);
  assert.equal(defaultChangePlan(plans, plans[2]), plans[3]);
  assert.equal(defaultChangePlan(plans, plans[3]), plans[2]);
  assert.equal(defaultChangePlan([plans[0]!], plans[0]), plans[0]);
  assert.equal(defaultChangePlan(plans, undefined), plans[0]);
});

it("provides localized plan picker and checkout copy", () => {
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    const copy = billingFormat(locale, "usd", PRICE).copy;
    assert.ok(copy.perMonthShort);
    assert.ok(copy.payAndStart.includes("{price}"));
    assert.ok(copy.appliedCode.includes("{code}"));
    assert.ok(copy.creditsPerMonth.includes("{credits}"));
    assert.ok(copy.changePlan && copy.changePlanTitle && copy.currentPlan && copy.currentPlanNote);
  }
});

it("selects the pack, threshold and period budget from monthly credits and local price", () => {
  const usd = "0.00125";
  const catalog = [200_000, 20_000, 80_000, 40_000].map(credits => ({
    ...packs[0]!, amountMicros: creditsToMicros(credits, usd), priceCents: credits / 4,
  }));
  for (const [price, monthly, pack, threshold, limit] of [
    [25, 20_000, 20_000, 4_000, 50], [50, 40_000, 20_000, 4_000, 100], [100, 80_000, 40_000, 10_000, 200],
    [250, 200_000, 80_000, 20_000, 500], [500, 400_000, 200_000, 40_000, 1_000], [750, 600_000, 200_000, 40_000, 2_000],
    [1_250, 1_000_000, 200_000, 40_000, 5_000], [3_500, 2_800_000, 200_000, 40_000, 7_000], [6_000, 4_800_000, 200_000, 40_000, 10_000],
  ]) {
    const plan = { name: "team", priceCents: price! * 100, valueMicros: creditsToMicros(monthly!, usd) };
    const result = defaultAutoTopUpChoices(plan, catalog, usd, "10000000000");
    assert.deepEqual(result, { on: false, amount: creditsToMicros(pack!, usd), threshold: creditsToMicros(threshold!, usd), limit: String(limit! * 1_000_000) });
    assert.ok(BigInt(result.threshold) < BigInt(result.amount));
  }
  // A local-currency pack costs more than twice this plan's price. The maximum may sit between menu options.
  assert.deepEqual(defaultAutoTopUpChoices(plans[0], packs, PRICE, "300000000"), {
    on: false, amount: packs[1]!.amountMicros, threshold: creditsToMicros(4_000, PRICE), limit: "300000000",
  });
  const tiny = { ...packs[0]!, amountMicros: "1" };
  assert.equal(defaultAutoTopUpChoices(undefined, [tiny], PRICE, "300000000").threshold, "0");
  assert.equal(defaultAutoTopUpChoices(undefined, [], PRICE, "300000000").amount, "");
});

it("measures the limit bar against the saved limit and pack, not a choice the page refused", () => {
  const auto = {
    mode: "card" as const, packs: packs.slice(0, 3), maxThresholdMicros: "100000000", maxPeriodLimitMicros: "10000000000", periodAutoTopUpMicros: "249000000",
  };
  assert.equal(savedAutoTopUpLimit({ ...auto, settings: null }), null);
  assert.deepEqual(
    savedAutoTopUpLimit({ ...auto, settings: { amountMicros: packs[2]!.amountMicros, thresholdMicros: "12500000", periodLimitMicros: "500000000" } }),
    { spent: 24_900, limit: 50_000, capped: true, percent: 50 },
  );
  assert.equal(savedAutoTopUpLimit({ ...auto, settings: { amountMicros: packs[1]!.amountMicros, thresholdMicros: "12500000", periodLimitMicros: "500000000" } })?.capped, false);
});

it("keeps the last saved auto top-up choices through off and on, and drops a refused limit", () => {
  const saved = { amountMicros: packs[1]!.amountMicros, thresholdMicros: "12500000", periodLimitMicros: "7500000000" };
  // The admin picked a limit below the pack (refused), then turned automatic top-up off: the saved choices come back.
  const refused = { on: false, threshold: saved.thresholdMicros, amount: saved.amountMicros, limit: "2500000000" };
  const off = syncAutoTopUp(refused, saved, null);
  assert.deepEqual(off, { on: false, threshold: saved.thresholdMicros, amount: saved.amountMicros, limit: saved.periodLimitMicros });
  // Turning it on again saves those choices, and the page follows them.
  assert.deepEqual(syncAutoTopUp({ ...off, on: true }, null, saved), { ...off, on: true });
  // Another save shows the new settings.
  const larger = { ...saved, amountMicros: packs[2]!.amountMicros };
  assert.equal(syncAutoTopUp(off, saved, larger).amount, packs[2]!.amountMicros);
  // Nothing saved before or after: the draft stays.
  const draft = { on: true, threshold: "1", amount: "2", limit: "3" };
  assert.deepEqual(syncAutoTopUp(draft, null, null), { ...draft, on: false });
});

it("waits after Checkout for the subscription grant and after a plan change for its credits", () => {
  const stripe = team();
  const report = { grants: [] } as unknown as BillingReport;
  const granted = { grants: [{ source: "subscription" }] } as unknown as BillingReport;
  // Checkout: the plan and its first grant.
  assert.equal(returnSettled(granted, { ...stripe, subscription: null }), false);
  assert.equal(returnSettled(report, stripe), false);
  assert.equal(returnSettled(granted, stripe), true);
  // A plan change: the new plan, then the paid upgrade invoice's credits.
  const invoice = {
    id: "in_1", date: "2026-11-02T00:00:00.000Z", kind: "plan_change", status: "paid", credits: "0", valueMicros: "0",
    amountMinor: 20_000, currency: "brl", pdfUrl: null,
  } as StripeBilling["invoices"][number];
  const valued = team({ invoices: [{ ...invoice, credits: "20000", valueMicros: "50000000" }] });
  assert.equal(returnSettled(report, stripe, "max"), false);
  assert.equal(returnSettled(report, team({ invoices: [invoice] }), "pro"), false);
  assert.equal(returnSettled(report, valued, "pro"), true);
  // An open upgrade invoice, or one from an earlier period, does not hold the page.
  assert.equal(returnSettled(report, team({ invoices: [{ ...invoice, status: "open" }] }), "pro"), true);
  assert.equal(returnSettled(report, team({ invoices: [{ ...invoice, date: "2026-10-20T00:00:00.000Z" }] }), "pro"), true);
});

it("dates the decline seven days before the grace deadline and a new plan's renewal a month out", () => {
  assert.equal(declinedOn("2026-11-07T10:00:00.000Z").toISOString(), "2026-10-31T10:00:00.000Z");
  assert.equal(nextMonth(new Date(2026, 0, 31)).getDate(), 28);
  assert.equal(nextMonth(new Date(2026, 10, 3)).getMonth(), 11);
});

it("keeps the confirmed automatic charge enabled when disabling fails or the response is lost", async (t) => {
  const saved = { on: true, amount: "10000000", threshold: "0", limit: "12500000" };
  const off = { ...saved, on: false };
  let displayed = saved;
  let reply: Response | undefined;
  t.mock.method(globalThis, "fetch", async () => {
    if (!reply) throw new Error("Connection closed");
    return reply;
  });
  const disable = () => saveAutoTopUpChoices("org", off, null, choices => { displayed = choices; });
  assert.equal(await disable(), "save");
  assert.deepEqual(displayed, saved);
  reply = Response.json({}, { status: 503 });
  assert.equal(await disable(), "save");
  assert.deepEqual(displayed, saved);
  reply = Response.json({ ok: true });
  assert.equal(await disable(), null);
  assert.deepEqual(displayed, off);
});
