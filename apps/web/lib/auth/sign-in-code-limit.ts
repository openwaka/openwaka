import { createHmac } from "node:crypto";

import { checkRateLimit } from "@vercel/firewall";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { signInApproval } from "../early-access-welcome";

export const SEND_SIGN_IN_CODE_PATH = "/email-otp/send-verification-otp";

/**
 * Cap sign-in codes at five per address per hour across all IPs. The per-IP limit of five requests per ten minutes
 * cannot protect an address from senders switching IPs.
 * Vercel WAF counts requests with the waka-sign-in-code-email rule in scripts/vercel-waf.mjs. The app passes that
 * ID to checkRateLimit.
 */
export const SIGN_IN_CODE_EMAIL_RULE_ID = "sign-in-code-email";

/**
 * Key each WAF bucket with a hex HMAC-SHA256 of the email using BETTER_AUTH_SECRET.
 * This keeps the address out of the WAF and logs and prevents matching guessed addresses without the secret.
 */
export function signInCodeEmailKey(email: string, secret: string): string {
  return createHmac("sha256", secret).update(email.trim().toLowerCase()).digest("hex");
}

/** Count a send and report whether this key exceeds its limit. */
export type SignInCodeEmailLimiter = (key: string, request: Request) => Promise<{ limited: boolean }>;

/**
 * Query the WAF only on Vercel production. The rule belongs to the waka project and previews are not built.
 * Allow local, pnpm e2e and unit test calls without contacting Vercel. Tests can inject
 * setSignInCodeEmailLimiterForTests.
 * If the rule is missing (not-found), log an error and allow the request. On errors or timeouts, throw so the
 * endpoint returns 500 without sending mail.
 */
export const wafSignInCodeEmailLimiter: SignInCodeEmailLimiter = async (key, request) => {
  if (process.env.VERCEL_ENV !== "production") return { limited: false };
  const result = await checkRateLimit(SIGN_IN_CODE_EMAIL_RULE_ID, { request, rateLimitKey: key, timeout: 5000 });
  if (result.error === "not-found") console.error(`[auth] WAF rate limit rule ${SIGN_IN_CODE_EMAIL_RULE_ID} is missing`);
  return { limited: result.rateLimited };
};

let limiter = wafSignInCodeEmailLimiter;

/** Override the per-email limiter for tests. Pass null to restore the WAF. */
export function setSignInCodeEmailLimiterForTests(next: SignInCodeEmailLimiter | null) {
  limiter = next ?? wafSignInCodeEmailLimiter;
}

/**
 * Better Auth plugin limiting sign-in code emails per address. User hooks run first, so signInCodesOnly in auth.ts
 * and BotID reject invalid types and bot requests before they consume the address's quota.
 * Requests blocked by the WAF's IP limit never reach this hook. Count HTTP requests only, excluding direct server
 * calls to auth.api.
 * Return 429 SIGN_IN_CODE_EMAIL_LIMIT when the limit is exceeded.
 */
export function signInCodeEmailLimit() {
  return {
    id: "sign-in-code-email-limit",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === SEND_SIGN_IN_CODE_PATH || ctx.path === "/email-otp/request-email-change",
          handler: createAuthMiddleware(async (ctx) => {
            const approval = await signInApproval(ctx);
            const email = ctx.path === SEND_SIGN_IN_CODE_PATH ? approval?.email ?? ctx.body?.email : ctx.body?.newEmail;
            if (!ctx.request || typeof email !== "string" || !email.trim()) return;
            const { limited } = await limiter(signInCodeEmailKey(email, ctx.context.secret), ctx.request);
            if (!limited) return;
            throw new APIError("TOO_MANY_REQUESTS", {
              code: "SIGN_IN_CODE_EMAIL_LIMIT",
              message: "Too many sign-in codes for this email",
            });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
