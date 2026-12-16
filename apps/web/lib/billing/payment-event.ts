import { createHash } from "node:crypto";

import { db } from "@waka/db";
import type Stripe from "stripe";

import { captureConversion } from "../analytics/server";
import { isOrgAdminRole } from "../api/org-role";
import { PIX_UPGRADE } from "./pix-upgrades";
import { stripeId } from "./stripe";
import { invoiceTopUpSource } from "./top-ups";

const SUBSCRIPTION_KINDS: Record<string, string> = {
  subscription_create: "subscription_started",
  subscription_cycle: "subscription_renewed",
  subscription_update: "subscription_upgraded",
};

export function paymentKind(invoice: Stripe.Invoice): string | undefined {
  if (invoice.metadata?.waka_kind === PIX_UPGRADE) return "subscription_upgraded";
  return invoiceTopUpSource(invoice) ?? SUBSCRIPTION_KINDS[invoice.billing_reason ?? ""];
}

/**
 * Record money a team paid, attributed to its owner because Stripe webhooks carry no member. Never throws: the webhook has
 * already applied the payment. Stripe may deliver invoice.paid more than once, so each invoice has one fixed event ID and time.
 */
export async function capturePayment(invoice: Stripe.Invoice) {
  try {
    const kind = paymentKind(invoice);
    const stripeCustomerId = stripeId(invoice.customer);
    if (!kind || !stripeCustomerId || invoice.status !== "paid" || invoice.amount_paid <= 0) return;
    const organization = await db.query.organization.findFirst({
      where: { stripeCustomerId },
      columns: { id: true },
      with: { members: { columns: { userId: true, role: true }, orderBy: { createdAt: "asc" } } },
    });
    const owner = organization?.members.find(({ role }) => role.split(",").includes("owner")) ?? organization?.members.find(({ role }) => isOrgAdminRole(role));
    if (!organization || !owner) return;
    const hex = createHash("sha256").update(`waka_payment_received:${invoice.id}`).digest("hex");
    captureConversion("waka_payment_received", owner.userId, undefined, {
      org_id: organization.id, kind, amount: invoice.amount_paid / 100, currency: invoice.currency, source: "stripe",
    }, {
      uuid: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
      timestamp: new Date((invoice.status_transitions?.paid_at ?? invoice.created) * 1_000),
    });
  } catch {
    console.warn("Product analytics delivery failed");
  }
}
