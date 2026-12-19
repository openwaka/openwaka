import type Stripe from "stripe";
import type { CreditUsageAlert } from "@waka/db/credits";

import { emailBillingAdmins, notifyCreditsAdded } from "../billing/billing-email";
import { holdLowCreditNotice } from "../billing/low-credit-notice";
import { getStripeConnection } from "../billing/stripe";
import { autoTopUpOutlook, tryAutoTopUp } from "../billing/top-ups";

/** True when a pack was paid for and credited. */
export async function autoTopUpAndNotify(stripe: Stripe, organizationId: string, trigger: "settings" | "spend" = "spend") {
  const result = await tryAutoTopUp(stripe, organizationId, trigger);
  if (result?.status === "paid" && result.credited) await notifyCreditsAdded(organizationId, result.credited, "top_up");
  if (result?.status === "requires_action") await emailBillingAdmins(organizationId, { invoiceUrl: result.url, kind: result.reminder ? "reminder" : "automatic" });
  else if (result?.limitLevel) await notifyTopUpLimit(organizationId, result.limitLevel);
  return result?.status === "paid" && Boolean(result.credited);
}

/** Tell admins how much of the automatic top-up budget is spent: by email, and at the pause also in their next direct chat with Waka. */
export async function notifyTopUpLimit(organizationId: string, limitLevel: 80 | 100) {
  await Promise.all([
    emailBillingAdmins(organizationId, { limitLevel }),
    limitLevel === 100 && holdLowCreditNotice(organizationId, "capped"),
  ]);
}

/** A 70% or 90% alert is only sent while automatic top-up would not refill the balance; it also waits for an admin's next direct chat. */
async function alertCreditUsage(organizationId: string, alert: CreditUsageAlert, stripe: Stripe | undefined) {
  if (alert.level === 100) return emailBillingAdmins(organizationId, alert);
  const outlook = stripe ? await autoTopUpOutlook(stripe, organizationId).catch(() => "off" as const) : "off";
  if (outlook === "refills") return;
  await Promise.all([
    emailBillingAdmins(organizationId, alert),
    holdLowCreditNotice(organizationId, outlook === "capped" ? "capped" : "low"),
  ]);
}

/**
 * What to do after a team's credit balance changed: top up automatically when the settings call for it, then alert the
 * administrators when usage crossed an alert level. The alert follows the top-up so that it sees the purchase; a pack
 * bought by the same charge makes a 70% or 90% alert stale, and the pause notice for the last pack is already out.
 * alertOnly sends the alert without topping up. Returns false when a step failed.
 */
export async function notifyCreditBalance(input: { organizationId: string; alert?: CreditUsageAlert; alertOnly?: boolean }): Promise<boolean> {
  const { organizationId, alert } = input;
  const stripe = getStripeConnection()?.stripe;
  let ok = true;
  let refilled = false;
  if (stripe && !input.alertOnly) {
    await autoTopUpAndNotify(stripe, organizationId).then((paid) => { refilled = paid; }, () => { ok = false; });
  }
  if (alert && !(refilled && alert.level !== 100)) ok = await alertCreditUsage(organizationId, alert, stripe).then(() => ok, () => false);
  if (!ok) console.error("[billing] Balance notification failed", organizationId);
  return ok;
}
