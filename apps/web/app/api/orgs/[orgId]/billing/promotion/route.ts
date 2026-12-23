import { billingEnabled, db } from "@waka/db";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { findCurrentSubscription, getStripeConnection, quotePromotion, requestCurrency } from "@/lib/billing/stripe";
import { captureProductEvent } from "@/lib/analytics/product-server";

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  if (!billingEnabled()) return json({ error: "not_found" }, 404);
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const stripe = getStripeConnection()?.stripe;
  if (!stripe) return json({ error: "not_found" }, 404);
  const { code, offer } = await request.json().catch(() => null) ?? {};
  const input = typeof code === "string" && offer === undefined ? { code }
    : typeof offer === "string" && code === undefined ? { offer } : null;
  if (!input) return json({ error: "invalid" }, 400);
  const currency = requestCurrency(request.headers);
  const org = await db.query.organization.findFirst({ where: { id: orgId }, columns: { stripeCustomerId: true } });
  const result = await findCurrentSubscription(orgId) ? "subscribed"
    : await quotePromotion(stripe, org?.stripeCustomerId ?? null, input, currency).catch(() => "unavailable" as const);
  captureProductEvent("waka_promotion_checked", { orgId, userId: ctx.actor.userId }, {
    entry_point: offer === undefined ? "manual" : "link", currency, outcome: typeof result === "string" ? result : "applied",
  });
  if (typeof result === "string") return json({ error: result }, result === "unavailable" ? 503 : 400);
  return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
}
