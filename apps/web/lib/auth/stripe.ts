import { transaction, billingEnabled, db, requireRow, tables } from "@waka/db";
import { stripe } from "@better-auth/stripe";

import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import type { Dub } from "dub";
import type Stripe from "stripe";

import { firstTeamCreator } from "../analytics/dub";
import { notifyTopUpLimit } from "../api/billing-balance";
import { isOrgAdminRole } from "../api/org-role";
import { checkoutPromotion, findCurrentSubscription, getStripeConnection, getStripePlans, getStripePluginPlans, isBillingCurrency, priceAmount, requestCurrency, stripeCheckoutParams, stripeId, stripeRequest, subscriptionPaymentDetails } from "../billing/stripe";
import { endSubscription, handleChargeDispute, handleRefundedCharge, handleSubscriptionInvoice, handleVoidedOrUncollectibleInvoice } from "../billing/stripe-invoices";
import { notifyCreditsAdded } from "../billing/billing-email";
import { captureProductEvent } from "../analytics/product-server";
import { captureBillingLifecycle } from "../billing/lifecycle-events";
import { capturePayment } from "../billing/payment-event";
import { applyPaidPixUpgrade, PIX_UPGRADE, startPixUpgrade, voidPixUpgrades } from "../billing/pix-upgrades";
import { grantPaidTopUpInvoice, invoiceTopUpSource, lockTeamBilling, teamBillingTransaction } from "../billing/top-ups";

export async function authorizeStripeReference(userId: string, referenceId: string, customerType: unknown) {
  if (customerType !== "organization") return false;
  const member = await db.query.member.findFirst({ where: { organizationId: referenceId, userId }, columns: { role: true } }).then((row) => row ?? null);
  return isOrgAdminRole(member?.role);
}

export function stripePlugins(dub?: Dub) {
  const connection = getStripeConnection();
  if (!connection) return [];
  const { stripe: stripeClient, webhookSecret } = connection;
  const plugin = stripe({
    stripeClient,
    stripeWebhookSecret: webhookSecret,
    createCustomerOnSignUp: false,
    organization: { enabled: true },
    subscription: {
      enabled: true,
      plans: getStripePluginPlans,
      authorizeReference: ({ user, referenceId }, ctx) =>
        authorizeStripeReference(user.id, referenceId, ctx.body?.customerType ?? ctx.query?.customerType),
      getCheckoutSessionParams: async ({ subscription }, request, ctx) => {
        // Read the same mapping Better Auth just resolved, including customers created in this transaction.
        const org = await ctx.context.adapter.findOne<{ stripeCustomerId: string | null }>({
          model: "organization", where: [{ field: "id", value: subscription.referenceId }],
        });
        if (!org?.stripeCustomerId) throw new APIError("SERVICE_UNAVAILABLE");
        if (!("resolvePromotion" in ctx.context) || typeof ctx.context.resolvePromotion !== "function") throw new APIError("SERVICE_UNAVAILABLE");
        const promotion: Awaited<ReturnType<typeof checkoutPromotion>> = await ctx.context.resolvePromotion(org.stripeCustomerId);
        if (promotion === "used") throw new APIError("CONFLICT", { code: "PROMOTION_ALREADY_USED", message: "This team has already used this promotion code." });
        if (promotion === "unavailable") throw new APIError("SERVICE_UNAVAILABLE");
        if (typeof promotion === "string") throw new APIError("BAD_REQUEST", { code: "PROMOTION_INVALID", message: "This promotion code is unavailable." });
        // Dub links this Stripe customer to the creator's customer from sign-up, then handles all invoices and reversals itself.
        const creator = dub && await firstTeamCreator(db, subscription.referenceId);
        return {
          params: {
            ...await stripeCheckoutParams(requestCurrency(ctx.headers ?? request?.headers)),
            ...promotion,
            ...(creator && { metadata: { dubCustomerExternalId: creator } }),
          },
        };
      },
    },
    onEvent: async (event) => {
      if (event.type === "invoice.paid" || event.type === "invoice.finalized" || event.type === "invoice.payment_failed") {
        const invoice = event.data.object;
        if (event.type === "invoice.paid" && invoice.metadata?.waka_kind === PIX_UPGRADE) {
          const credited = await applyPaidPixUpgrade(stripeClient, invoice);
          if (credited && invoice.metadata?.organizationId) await notifyCreditsAdded(invoice.metadata.organizationId, credited, "plan", invoice.status_transitions?.paid_at);
        } else if (event.type === "invoice.paid" && invoiceTopUpSource(invoice)) {
          const grant = await grantPaidTopUpInvoice(invoice);
          if (grant) await notifyCreditsAdded(grant.organizationId, grant.credited, "top_up", invoice.status_transitions?.paid_at);
          if (grant?.limitLevel) await notifyTopUpLimit(grant.organizationId, grant.limitLevel);
        } else {
          await handleSubscriptionInvoice(stripeClient, invoice, event.type, event.created);
        }
        if (event.type === "invoice.paid") await capturePayment(invoice);
      }
      if (event.type === "charge.refunded") await handleRefundedCharge(stripeClient, event.data.object);
      if (event.type === "charge.dispute.created" || event.type === "charge.dispute.funds_withdrawn" || event.type === "charge.dispute.closed") {
        await handleChargeDispute(stripeClient, event.data.object, event.type);
      }
      if (event.type === "invoice.voided" || event.type === "invoice.marked_uncollectible") {
        await handleVoidedOrUncollectibleInvoice(stripeClient, event.data.object, event.type);
      }
      if (event.type === "customer.subscription.deleted") await endSubscription(stripeClient, event.data.object, event.created);
      await captureBillingLifecycle(event);
    },
  });

  // The plugin needs to read these fields internally, but only its Stripe flows may write them.
  const schema = plugin.schema;
  for (const model of ["organization", "user"] as const) {
    const field = schema?.[model]?.fields.stripeCustomerId;
    if (field) Object.assign(field, { input: false });
  }

  return [{
    ...plugin,
    hooks: {
      before: [{
        matcher: (ctx: { path?: string }) => Boolean(ctx.path?.startsWith("/subscription/") && ctx.path !== "/subscription/success"),
        handler: createAuthMiddleware(async (ctx) => {
          if (!billingEnabled()) throw new APIError("NOT_FOUND");
          // Better Auth skips authorizeReference for the signed-in user's personal subscription.
          if ((ctx.body?.customerType ?? ctx.query?.customerType) !== "organization") throw new APIError("FORBIDDEN");
          if (ctx.path === "/subscription/list") return;

          const session = await getSessionFromCtx(ctx);
          const referenceId = ctx.body?.referenceId ?? session?.session.activeOrganizationId;
          if (!session) throw new APIError("UNAUTHORIZED");
          if (typeof referenceId !== "string" || !await authorizeStripeReference(session.user.id, referenceId, "organization")) {
            throw new APIError("FORBIDDEN");
          }
          const cancel = ctx.path === "/subscription/cancel";
          if (ctx.path === "/subscription/billing-portal" || cancel) {
            const requestedSubscriptionId = cancel ? ctx.body?.subscriptionId : undefined;
            const current = typeof requestedSubscriptionId === "string" && requestedSubscriptionId
              ? await db.query.subscription
                .findFirst({
                  where: { referenceId, stripeSubscriptionId: requestedSubscriptionId },
                  columns: { stripeSubscriptionId: true },
                })
                .then((row) => row ?? null)
              : await findCurrentSubscription(referenceId);
            if (!current?.stripeSubscriptionId) return;
            const subscription = await stripeClient.subscriptions.retrieve(
              current.stripeSubscriptionId, { expand: ["default_payment_method"] }, stripeRequest,
            );
            if (subscription.currency !== "brl" || (await subscriptionPaymentDetails(stripeClient, subscription)).type !== "pix") return;
            if (cancel && !["active", "trialing"].includes(subscription.status)) {
              throw new APIError("BAD_REQUEST", { message: "Invalid subscription reference" });
            }
            const configuration = process.env.STRIPE_PIX_PORTAL_CONFIGURATION_ID?.trim();
            const customer = stripeId(subscription.customer);
            if (!configuration || !customer) throw new APIError("SERVICE_UNAVAILABLE", { message: "Pix billing portal is unavailable" });
            const returnUrl = ctx.body?.returnUrl ?? "/";
            if (typeof returnUrl !== "string" || !ctx.context.isTrustedOrigin(returnUrl, { allowRelativePaths: true })) {
              throw new APIError("FORBIDDEN", { message: "Invalid callback URL" });
            }
            const return_url = new URL(returnUrl, ctx.context.baseURL).href;
            const locale = typeof ctx.body?.locale === "string" ? ctx.body.locale.trim() : undefined;
            const { url } = await stripeClient.billingPortal.sessions.create({
              configuration,
              customer,
              return_url,
              locale: locale ? locale as Stripe.BillingPortal.SessionCreateParams.Locale : undefined,
              flow_data: cancel ? {
                type: "subscription_cancel",
                subscription_cancel: { subscription: subscription.id },
                after_completion: { type: "redirect", redirect: { return_url } },
              } : undefined,
            }, stripeRequest);
            return ctx.json({ url, redirect: !ctx.body?.disableRedirect });
          }
          if (ctx.path !== "/subscription/upgrade") return;

          const current = await findCurrentSubscription(referenceId);
          // Use Stripe's current price in case a previous update's webhook has yet to arrive.
          const subscription = current?.stripeSubscriptionId ? await stripeClient.subscriptions.retrieve(
            current.stripeSubscriptionId, { expand: ["default_payment_method", "items.data.price.currency_options"] }, stripeRequest,
          ) : null;
          const currency = subscription ? subscription.currency : requestCurrency(ctx.headers ?? ctx.request?.headers);
          if (!isBillingCurrency(currency)) throw new APIError("BAD_REQUEST", { message: "Unsupported subscription currency" });
          const plans = await getStripePlans(currency);
          const planName = ctx.body?.plan;
          const target = typeof planName === "string" && plans.find((plan) => plan.name.toLowerCase() === planName.toLowerCase());
          if (!target) throw new APIError("BAD_REQUEST", { message: "Unknown subscription plan" });

          if (ctx.body.subscriptionId && ctx.body.subscriptionId !== current?.stripeSubscriptionId) {
            throw new APIError("BAD_REQUEST", { message: "Invalid subscription reference" });
          }
          const { promotionCode = "", promotionQuote, ...metadata } = ctx.body.metadata ?? {};
          if (typeof promotionCode !== "string" || !/^[a-zA-Z0-9-]{0,500}$/.test(promotionCode.trim()) || (subscription && promotionCode.trim())
            || (promotionQuote !== undefined && (!promotionCode.trim() || promotionQuote?.currency !== currency
              || promotionQuote.priceCents !== target.priceCents || !Number.isInteger(promotionQuote.firstCents) || typeof promotionQuote.id !== "string"))) {
            throw new APIError("BAD_REQUEST", { code: "PROMOTION_INVALID", message: "This promotion code is unavailable." });
          }
          const body = {
            ...ctx.body,
            // Better Auth otherwise forwards caller metadata to the Stripe customer, subscription and Checkout.
            metadata: Object.fromEntries(Object.entries(metadata).filter(([key]) => !/^dub/i.test(key))),
            plan: target.name,
            referenceId,
            annual: false,
            seats: 1,
            scheduleAtPeriodEnd: false,
            subscriptionId: current?.stripeSubscriptionId ?? undefined,
          };
          if (!subscription) {
            const result = await transaction(async (db) => {
              await lockTeamBilling(db, referenceId);
              const org = await db.query.organization.findFirst({ where: { id: referenceId }, columns: { stripeCustomerId: true } }).then(requireRow);
              if (org.stripeCustomerId) {
                const customer = org.stripeCustomerId;
                // Expire older links first. If Checkout wins the race, expiry fails or the new subscription is already visible.
                for await (const checkout of stripeClient.checkout.sessions.list({ customer, status: "open", limit: 100 }, stripeRequest)) {
                  if (checkout.mode === "subscription" && checkout.client_reference_id === referenceId) {
                    await stripeClient.checkout.sessions.expire(checkout.id, {}, stripeRequest);
                  }
                }
                for await (const sub of stripeClient.subscriptions.list({ customer, status: "all", limit: 100 }, stripeRequest)) {
                  if (sub.metadata.referenceId === referenceId && !["canceled", "incomplete_expired"].includes(sub.status)) {
                    throw new APIError("CONFLICT", { message: "A subscription has already started. Refresh Billing." });
                  }
                }
              }
              // Better Auth creates the customer mapping and incomplete subscription on this connection.
              const adapter = drizzleAdapter(db, { provider: "pg", schema: tables })(ctx.context.options);
              const resolvePromotion = (customer: string) => checkoutPromotion(stripeClient, customer, promotionCode.trim(),
                promotionQuote && { ...promotionQuote, currency, plan: target.name });
              return plugin.endpoints.upgradeSubscription({
                context: { ...ctx.context, adapter, resolvePromotion }, request: ctx.request, body,
                headers: ctx.headers ?? ctx.request?.headers ?? new Headers(),
              });
            }, teamBillingTransaction);
            if (result.url) captureProductEvent("waka_checkout_started", {
              orgId: referenceId, userId: session.user.id, key: "id" in result && typeof result.id === "string" ? result.id : undefined,
            }, { kind: "subscription", currency, promotion: Boolean(promotionCode.trim()) });
            return ctx.json(result);
          }
          if (current?.status !== "active" && current?.status !== "trialing") {
            throw new APIError("BAD_REQUEST", { message: "Resolve the subscription payment before changing plans" });
          }

          const [item] = subscription.items.data;
          const price = item ? priceAmount(item.price, currency) : null;
          if (!item || subscription.items.data.length !== 1 || price == null
            || (subscription.status !== "active" && subscription.status !== "trialing")
            || subscription.cancel_at || subscription.cancel_at_period_end || subscription.pending_update) {
            throw new APIError("BAD_REQUEST", { message: "This subscription cannot change plans yet" });
          }
          if (item.price.id === target.priceId) throw new APIError("BAD_REQUEST", { message: "Already subscribed to this plan" });
          const downgrade = target.priceCents < price;
          if (Boolean(ctx.body.scheduleAtPeriodEnd) !== downgrade) {
            throw new APIError("CONFLICT", { message: "The current plan changed. Review the change and try again" });
          }
          if (currency === "brl" && (await subscriptionPaymentDetails(stripeClient, subscription)).type === "pix") {
            if (!downgrade) {
              const result = await startPixUpgrade(stripeClient, referenceId, subscription, target.priceId, session.user.id);
              if (result.status === "upgrade_pending") throw new APIError("CONFLICT", { message: "A plan change is already pending" });
              if (result.status === "requires_action") return ctx.json(result);
              return ctx.json({ status: "paid", url: "/billing?plan=" + encodeURIComponent(target.name.toLowerCase()), redirect: true });
            }
            // The latest change wins: a downgrade voids any upgrade invoice still waiting for payment.
            if (await voidPixUpgrades(stripeClient, stripeId(subscription.customer)!, () => true)) {
              throw new APIError("CONFLICT", { message: "A plan change is already pending" });
            }
          }
          return { context: {
            body: {
              ...body,
              scheduleAtPeriodEnd: downgrade,
              returnUrl: downgrade ? body.returnUrl : "/billing?plan=" + encodeURIComponent(target.name.toLowerCase()),
            },
            // This upgrade finishes in the plugin endpoint after the authorization hook returns.
            onUpgradeCheckout: downgrade ? undefined : () => captureProductEvent("waka_checkout_started",
              { orgId: referenceId, userId: session.user.id }, { kind: "upgrade", currency }),
          } };
        }),
      }],
      after: [{
        matcher: (ctx: { path?: string }) => ctx.path === "/subscription/upgrade",
        handler: createAuthMiddleware(async (ctx) => {
          const result = ctx.context.returned;
          if (result && typeof result === "object" && "url" in result && result.url
            && "onUpgradeCheckout" in ctx && typeof ctx.onUpgradeCheckout === "function") ctx.onUpgradeCheckout();
        }),
      }],
    },
  }];
}
