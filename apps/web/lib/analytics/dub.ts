import type { BetterAuthPlugin } from "@better-auth/core";
import { queueAfterTransactionHook, tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { dubAnalytics } from "@dub/better-auth";
import { Dub } from "dub";
import { tables, type Database } from "@waka/db";
import { and, eq, isNull, ne, notExists } from "drizzle-orm";

import { afterResponse } from "../after-response";
import { isPlaceholderEmail } from "../auth/placeholder-email";
import { dubAttributionEnabled } from "../partner-program";
import { DUB_WINDOW_DAYS, validDubClick } from "./dub-click";
import { isPublicRegistration } from "./private-links";

const LEAD_EVENT = "Sign Up";
/** Bind the deferred signup to its account, including when a different user signs in on the same browser. */
const DUB_SIGNUP_COOKIE = "waka_dub_signup";

export function createDubClient() {
  const token = process.env.DUB_API_KEY?.trim();
  if (!dubAttributionEnabled() || !token) return;
  return new Dub({ token, timeoutMs: 2500, retryConfig: { strategy: "none" } });
}

/**
 * Dub's deferred lead tracking (https://dub.co/docs/conversions/leads/deferred): at sign-up Dub stores the click on a
 * customer keyed by the user ID without counting a lead. The user's first eligible team qualifies it (qualifyDubLead).
 * No name, email or avatar leaves Waka.
 */
export function dubPlugin(dubClient: Dub): BetterAuthPlugin {
  return dubAnalytics({
    dubClient,
    customLeadTrack: async (user, ctx) => {
      const clickId = ctx.getCookie("dub_id");
      // The plugin also expires the cookie, but without a Path, which leaves the landing page's `Path=/` cookie in place.
      ctx.setCookie("dub_id", "", { path: "/", maxAge: 0 });
      if (!validDubClick(clickId) || isPlaceholderEmail(user.email)
        || !isPublicRegistration(ctx.headers ?? ctx.request?.headers)) return;
      try {
        await dubClient.track.lead({ clickId, customerExternalId: user.id, eventName: LEAD_EVENT, mode: "deferred" });
      } catch {
        // Never log the response body, API key or click. Attribution must not prevent sign-up.
        console.warn("Dub deferred lead failed");
        return;
      }
      await ctx.setSignedCookie(DUB_SIGNUP_COOKIE, user.id, ctx.context.secret, {
        path: "/", maxAge: DUB_WINDOW_DAYS * 86_400, httpOnly: true, sameSite: "lax",
        secure: ctx.context.baseURL.startsWith("https://"),
      });
    },
  });
}

/** Checkout must not infer a missing attribution from the current roster, including for legacy teams. */
export async function teamDubCustomerId(database: Database, organizationId: string): Promise<string | undefined> {
  const team = await database.query.organization.findFirst({
    where: { id: organizationId }, columns: { dubCustomerExternalId: true },
  });
  return team?.dubCustomerExternalId ?? undefined;
}

/** Only the creator's first membership with a successful starter claim qualifies. Record it in the
 * creation transaction while the creator is known, before membership changes could affect the result. */
async function bindDubCustomer(tx: Database, userId: string, organizationId: string) {
  const otherMembership = tx.select({ id: tables.member.id }).from(tables.member).where(and(
    eq(tables.member.userId, userId), ne(tables.member.organizationId, organizationId),
  ));
  const [attribution] = await tx.update(tables.organization)
    .set({ dubCustomerExternalId: userId })
    .where(and(
      eq(tables.organization.id, organizationId),
      eq(tables.organization.starterCreditsEligible, true),
      isNull(tables.organization.dubCustomerExternalId),
      notExists(otherMembership),
    ))
    .returning({ id: tables.organization.id });
  return !!attribution;
}

/**
 * The first team created from a referred browser decides the lead. After commit, an eligible team turns the deferred
 * customer into a `Sign Up` lead in the background. A failure is logged and never replayed.
 */
export async function qualifyDubLead(dub: Dub, tx: Database, userId: string, organizationId: string) {
  const ctx = tryGetCurrentAuthEndpointContext();
  if (!ctx?.getCookie?.(DUB_SIGNUP_COOKIE)) return;
  const signupUserId = await ctx.getSignedCookie?.(DUB_SIGNUP_COOKIE, ctx.context.secret);
  // A different account on this browser must neither use nor consume the signed signup.
  if (signupUserId && signupUserId !== userId) return;
  const eligible = signupUserId === userId && await bindDubCustomer(tx, userId, organizationId);
  await queueAfterTransactionHook(async () => {
    ctx.setCookie?.(DUB_SIGNUP_COOKIE, "", { path: "/", maxAge: 0 });
    if (!eligible) return;
    afterResponse(async () => {
      try {
        await dub.track.lead({ clickId: "", customerExternalId: userId, eventName: LEAD_EVENT });
      } catch {
        console.warn("Dub lead qualification failed");
      }
    });
  });
}
