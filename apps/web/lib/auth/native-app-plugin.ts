import { createHash, randomBytes } from "node:crypto";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { bearer } from "better-auth/plugins";
import type { BetterAuthPlugin } from "better-auth";
import type { SignInMethods } from "@waka/protocol/api";
import { z } from "zod";

import { legalLinks } from "./legal-links";
import { offeredMethods } from "./native-sign-in";
import { socialProviders } from "./social-providers";

const CODE_TTL_MS = 2 * 60 * 1000;
const SESSION_PATH = "/native-app/session";
/** 32 bytes in unpadded base64url: a SHA-256 digest, a code or a verifier. */
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const digest = (value: string) => createHash("sha256").update(value).digest("base64url");

/**
 * Sign-in for the Waka app. The app opens /native-sign-in in the system browser, where every sign-in method and its bot
 * check already work, and gets a one-time code back through its `waka://` link. PKCE ties the code to the app that asked:
 * another app that claims the same scheme receives the code but not the verifier. The app shows the methods itself, and
 * names the chosen one in that address (native-sign-in.ts).
 *
 * The app gets a session of its own, so switching teams or signing out in the browser leaves it alone.
 */
export function nativeAppPlugin() {
  const { hooks } = bearer({ requireSignature: true });
  return {
    id: "native-app",
    hooks: {
      // The app sends its signed session token instead of a cookie. An unsigned token, as the database stores it, is refused.
      before: hooks.before,
      // The app reads its token from the `set-auth-token` header. Any other response would show page scripts the browser's token.
      after: hooks.after.map((hook) => ({ ...hook, matcher: ({ path }: { path?: string }) => path === SESSION_PATH })),
    },
    endpoints: {
      listNativeAppMethods: createAuthEndpoint("/native-app/methods", { method: "GET" }, async (ctx) =>
        ctx.json({ methods: offeredMethods(socialProviders()), legal: legalLinks() } satisfies SignInMethods)),
      createNativeAppCode: createAuthEndpoint("/native-app/code", {
        method: "POST",
        use: [sessionMiddleware],
        body: z.strictObject({ challenge: token }),
      }, async (ctx) => {
        const code = randomBytes(32).toString("base64url");
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: `native-app:${digest(code)}`,
          value: JSON.stringify({ challenge: ctx.body.challenge, session: ctx.context.session.session.token }),
          expiresAt: new Date(Date.now() + CODE_TTL_MS),
        });
        return ctx.json({ code });
      }),
      createNativeAppSession: createAuthEndpoint(SESSION_PATH, {
        method: "POST",
        body: z.strictObject({ code: token, verifier: token }),
      }, async (ctx) => {
        const { internalAdapter } = ctx.context;
        const stored = await internalAdapter.consumeVerificationValue(`native-app:${digest(ctx.body.code)}`);
        const request = stored && JSON.parse(stored.value) as { challenge: string; session: string };
        if (!request || request.challenge !== digest(ctx.body.verifier)) throw new APIError("BAD_REQUEST", { code: "INVALID_CODE", message: "Invalid or expired code" });
        // Signing out in the browser before the app redeems the code cancels it.
        const browser = await internalAdapter.findSession(request.session);
        if (!browser || browser.session.expiresAt <= new Date()) throw new APIError("BAD_REQUEST", { code: "INVALID_CODE", message: "Invalid or expired code" });
        const session = await internalAdapter.createSession(browser.user.id, false, {
          activeOrganizationId: browser.session.activeOrganizationId,
          // Keep the browser's sign-in time: opening the app is not a recent sign-in (session-freshness.ts).
          createdAt: browser.session.createdAt,
        });
        await setSessionCookie(ctx, { session, user: browser.user }, false);
        return ctx.json({ ok: true });
      }),
    },
  } satisfies BetterAuthPlugin;
}
