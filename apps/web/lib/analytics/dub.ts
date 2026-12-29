import type { BetterAuthPlugin } from "@better-auth/core";
import { queueAfterTransactionHook, tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { dubAnalytics } from "@dub/better-auth";
import { Dub } from "dub";
import { tables, type Database } from "@waka/db";
import { and, asc, eq, lt, ne } from "drizzle-orm";

import { afterResponse } from "../after-response";
import { isPlaceholderEmail } from "../auth/placeholder-email";
import { dubAttributionEnabled } from "../partner-program";
import { DUB_WINDOW_DAYS, validDubClick } from "./dub-click";
import { isPublicRegistration } from "./private-links";

const LEAD_EVENT = "Sign Up";
/** Marks a browser whose sign-up created a deferred Dub customer, so only that browser's first team qualifies the lead. */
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
      ctx.setCookie(DUB_SIGNUP_COOKIE, "1", {
        path: "/", maxAge: DUB_WINDOW_DAYS * 86_400, httpOnly: true, sameSite: "lax",
        secure: ctx.context.baseURL.startsWith("https://"),
      });
    },
  });
}

/**
 * The user who created `organizationId` when that team was their first membership and won starter credits. Only this team
 * carries the creator's Dub customer, so a later team never moves the Stripe mapping in Dub.
 */
export async function firstTeamCreator(database: Database, organizationId: string): Promise<string | undefined> {
  const team = await database.query.organization.findFirst({
    where: { id: organizationId }, columns: { starterCreditsEligible: true },
  });
  if (!team || (!team.starterCreditsEligible && !await database.$count(tables.creditGrant, and(
    eq(tables.creditGrant.organizationId, organizationId), eq(tables.creditGrant.source, "early_access"),
  )))) return;
  const [creator] = await database.select({ userId: tables.member.userId, joinedAt: tables.member.createdAt })
    .from(tables.member).where(eq(tables.member.organizationId, organizationId))
    .orderBy(asc(tables.member.createdAt)).limit(1);
  if (!creator || await database.$count(tables.member, and(
    eq(tables.member.userId, creator.userId),
    ne(tables.member.organizationId, organizationId),
    lt(tables.member.createdAt, creator.joinedAt),
  ))) return;
  return creator.userId;
}

/**
 * The first team created from a referred browser decides the lead. After commit, an eligible team turns the deferred
 * customer into a `Sign Up` lead in the background. A failure is logged and never replayed.
 */
export async function qualifyDubLead(dub: Dub, tx: Database, userId: string, organizationId: string) {
  const ctx = tryGetCurrentAuthEndpointContext();
  if (!ctx?.getCookie?.(DUB_SIGNUP_COOKIE)) return;
  const eligible = await firstTeamCreator(tx, organizationId) === userId;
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
