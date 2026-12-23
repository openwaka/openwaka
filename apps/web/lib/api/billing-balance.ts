import type Stripe from "stripe";
import { db, USAGE_ALERT_PREFIX } from "@waka/db";
import type { CreditUsageAlert } from "@waka/db/credits";
import { sql } from "drizzle-orm";

import { emailBillingAdmins, notifyCreditsAdded } from "../billing/billing-email";
import { holdLowCreditNotice } from "../billing/low-credit-notice";
import { findCurrentSubscription, getAutoTopUpPacks, getStripeConnection, isBillingCurrency, stripeRequest } from "../billing/stripe";
import { configuredAutoTopUp, tryAutoTopUp } from "../billing/top-ups";
import { readRunway } from "./billing-usage";

export async function autoTopUpAndNotify(stripe: Stripe, organizationId: string, trigger: "settings" | "spend" = "spend") {
  const result = await tryAutoTopUp(stripe, organizationId, trigger);
  if (result?.status === "paid" && result.credited) await notifyCreditsAdded(organizationId, result.credited, "top_up", result.paidAt);
  if (result?.status === "requires_action") await emailBillingAdmins(organizationId, { invoiceUrl: result.url, kind: result.reminder ? "reminder" : "automatic" });
  else if (result?.limitLevel) await notifyTopUpLimit(organizationId, result.limitLevel);
}

/** Tell admins how much of the automatic top-up budget is spent: by email, and at the pause also in their next direct chat with Waka. */
export async function notifyTopUpLimit(organizationId: string, limitLevel: 80 | 100) {
  await Promise.all([
    emailBillingAdmins(organizationId, { limitLevel }),
    limitLevel === 100 && holdLowCreditNotice(organizationId, "capped"),
  ]);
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

/** Outlives any monthly billing period, so a period's marker is still there when the period ends. */
const USAGE_ALERT_TTL_DAYS = 90;

/** True for the first alert at this level in the team's billing period. A new period has a new key. */
async function claimUsageAlert(organizationId: string, { periodKey, level }: Extract<CreditUsageAlert, { periodKey: string }>) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${USAGE_ALERT_PREFIX} AND expires_at <= now()`);
  const claimed = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${USAGE_ALERT_PREFIX}, ${[organizationId, periodKey, level].join(":")}, '1', now() + ${USAGE_ALERT_TTL_DAYS} * interval '1 day')
    ON CONFLICT DO NOTHING RETURNING cache_key
  `, "objects");
  return claimed.length === 1;
}

async function sendUsageAlert(organizationId: string, alert: CreditUsageAlert) {
  if (alert.level === 100) return emailBillingAdmins(organizationId, alert);
  if (await hasAutoTopUpPack(organizationId).catch(() => false)) return;
  if (!await claimUsageAlert(organizationId, alert)) return;
  const { runOutAt } = await readRunway(db, organizationId, BigInt(alert.remainingMicros), new Date());
  // The chat warning follows the same 70% and 90% alerts, including when email is not configured.
  await Promise.all([
    emailBillingAdmins(organizationId, { ...alert, runOutAt }),
    holdLowCreditNotice(organizationId, "low"),
  ]);
}

/**
 * What to do after a team's credit balance changed: email the administrators when usage crossed an alert level (a
 * team with an auto top-up pack is only told at 100%, and 70% and 90% are sent once per billing period) and top up automatically when the settings call for it.
 * alertOnly sends the alert without topping up. Returns false when a step failed.
 */
export async function notifyCreditBalance(input: { organizationId: string; alert?: CreditUsageAlert; alertOnly?: boolean }): Promise<boolean> {
  const { organizationId, alert } = input;
  const tasks: Promise<unknown>[] = [];
  if (alert) tasks.push(sendUsageAlert(organizationId, alert));
  const stripe = input.alertOnly ? undefined : getStripeConnection()?.stripe;
  if (stripe) tasks.push(autoTopUpAndNotify(stripe, organizationId));
  const results = await Promise.allSettled(tasks);
  if (results.some((result) => result.status === "rejected")) {
    console.error("[billing] Balance notification failed", organizationId);
    return false;
  }
  return true;
}
