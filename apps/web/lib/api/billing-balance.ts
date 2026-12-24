import type Stripe from "stripe";
import { billingEnabled, db } from "@waka/db";
import type { CreditUsageAlert } from "@waka/db/credits";

import { emailBillingAdmins, notifyCreditsAdded } from "../billing/billing-email";
import { scheduleCreditDms, type CreditAlert } from "../billing/slack-credit-alert";
import { findCurrentSubscription, getAutoTopUpPacks, getStripeConnection, isBillingCurrency, stripeRequest } from "../billing/stripe";
import { configuredAutoTopUp, tryAutoTopUp } from "../billing/top-ups";
import { teamAdminRecipients } from "../notification-emails";
import { readRunway, readSpendSummary } from "./billing-usage";

export async function autoTopUpAndNotify(stripe: Stripe, organizationId: string, trigger: "settings" | "spend" = "spend") {
  const result = await tryAutoTopUp(stripe, organizationId, trigger);
  if (result?.status === "paid" && result.credited) await notifyCreditsAdded(organizationId, result.credited, "top_up", result.paidAt);
  if (result?.status === "requires_action") await emailBillingAdmins(organizationId, { invoiceUrl: result.url, kind: result.reminder ? "reminder" : "automatic" });
  else if (result?.limitLevel) await notifyTopUpLimit(organizationId, result.limitLevel);
}

async function notifyAdmins(organizationId: string, alert: CreditAlert, topUp?: Promise<unknown>) {
  const admins = await teamAdminRecipients(organizationId);
  if (!admins) return;
  await Promise.all([
    emailBillingAdmins(organizationId, alert, admins),
    // The DM says work has paused, which an automatic top-up may be about to prevent.
    Promise.allSettled([topUp]).then(() => scheduleCreditDms(organizationId, admins, alert)).catch(() => console.warn("[billing] Could not schedule credit alerts")),
  ]);
}

export async function notifyTopUpLimit(organizationId: string, limitLevel: 80 | 100) {
  if (billingEnabled()) await notifyAdmins(organizationId, { limitLevel });
}

async function hasAutoTopUpPack(organizationId: string) {
  const stripe = getStripeConnection()?.stripe;
  if (!stripe) return false;
  const settings = await configuredAutoTopUp(organizationId);
  if (!settings) return false;
  const current = await findCurrentSubscription(organizationId);
  if (!current?.stripeSubscriptionId) return false;
  const { currency } = await stripe.subscriptions.retrieve(current.stripeSubscriptionId, {}, stripeRequest);
  return isBillingCurrency(currency) && (await getAutoTopUpPacks(currency)).some(pack => pack.amountMicros === settings.amountMicros.toString());
}

/** An alert without the summary still tells admins what they must know. */
const spendSummary = (organizationId: string) => readSpendSummary(organizationId).catch(() => {
  console.warn("[billing] Could not summarize credit usage");
  return null;
});

async function sendUsageAlert(organizationId: string, alert: CreditUsageAlert, topUp?: Promise<unknown>) {
  // The charge transaction claims every level, including an empty balance again after a refill.
  if (alert.level === 100) return notifyAdmins(organizationId, { ...alert, spend: await spendSummary(organizationId) }, topUp);
  if (await hasAutoTopUpPack(organizationId).catch(() => false)) return;
  const [{ runOutAt }, spend] = await Promise.all([readRunway(db, organizationId, BigInt(alert.remainingMicros), new Date()), spendSummary(organizationId)]);
  await notifyAdmins(organizationId, { ...alert, runOutAt, spend });
}

/**
 * What to do after a team's credit balance changed: notify administrators when usage crossed an alert level (a
 * team with an auto top-up pack is only told at 100%, and 70% and 90% come once each until credits are added) and top up automatically when the settings call for it.
 * alertOnly sends the alert without topping up. Returns false when a step failed.
 */
export async function notifyCreditBalance(input: { organizationId: string; alert?: CreditUsageAlert; alertOnly?: boolean }): Promise<boolean> {
  if (!billingEnabled()) return true;
  const { organizationId, alert } = input;
  const stripe = input.alertOnly ? undefined : getStripeConnection()?.stripe;
  const topUp = stripe && autoTopUpAndNotify(stripe, organizationId);
  const results = await Promise.allSettled([topUp, alert && sendUsageAlert(organizationId, alert, topUp)]);
  if (results.some((result) => result.status === "rejected")) {
    console.error("[billing] Balance notification failed", organizationId);
    return false;
  }
  return true;
}
