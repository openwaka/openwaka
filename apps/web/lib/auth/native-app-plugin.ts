import { createHash, randomBytes, randomInt } from "node:crypto";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { bearer } from "better-auth/plugins";
import type { BetterAuthPlugin } from "better-auth";
import { db } from "@waka/db";
import type { SignInMethods } from "@waka/protocol/api";
import { z } from "zod";

import { isNativeClientEnabled } from "../feature-flags";
import { legalLinks } from "./legal-links";
import { offeredMethods } from "./native-sign-in";
import { socialProviders } from "./social-providers";

/** Long enough to read six digits in the browser and type them in the app. */
const CODE_TTL_MS = 5 * 60 * 1000;
/** Six digits can be guessed, so this many wrong codes end a request. */
const TRIES = 5;
const SESSION_PATH = "/native-app/session";
/** 32 bytes in unpadded base64url: a SHA-256 digest, the code of a link or a verifier. */
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
/** Where a request waits after the person confirmed it, by its challenge. */
const requestKey = (challenge: string) => `native-app:${challenge}`;
type Confirmed = { code: string; digits: string; session: string; tries: number };
/** Whether the app is open to one of this person's teams. Someone without a team needs it open to everyone. */
async function appIsOpen(userId: string) {
  const teams = await db.query.member.findMany({ where: { userId }, columns: { organizationId: true } });
  return (await Promise.all([undefined, ...teams.map(({ organizationId }) => organizationId)].map(isNativeClientEnabled))).includes(true);
}
const invalidCode = () => new APIError("BAD_REQUEST", { code: "INVALID_CODE", message: "Invalid or expired code" });

/**
 * Sign-in for the Waka app. The app opens /native-sign-in in the system browser, where every sign-in method and its bot
 * check already work, and gets a one-time code back through its `waka://` link. Where that link opens nothing, the person
 * types the six digits that the page shows. PKCE ties both to the app that asked: another app that claims the same scheme
 * receives the code but not the verifier. The app shows the methods itself, and names the chosen one in that address
 * (native-sign-in.ts).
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
        if (!await appIsOpen(ctx.context.session.user.id)) throw new APIError("FORBIDDEN", { code: "NATIVE_APP_NOT_OPEN", message: "The Setall app is not open to this team" });
        const code = randomBytes(32).toString("base64url");
        const digits = String(randomInt(1_000_000)).padStart(6, "0");
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: requestKey(ctx.body.challenge),
          value: JSON.stringify({ code: digest(code), digits, session: ctx.context.session.session.token, tries: TRIES } satisfies Confirmed),
          expiresAt: new Date(Date.now() + CODE_TTL_MS),
        });
        return ctx.json({ code, digits });
      }),
      createNativeAppSession: createAuthEndpoint(SESSION_PATH, {
        method: "POST",
        body: z.strictObject({ code: z.union([token, z.string().regex(/^\d{6}$/)]), verifier: token }),
      }, async (ctx) => {
        const { internalAdapter } = ctx.context;
        const { code, verifier } = ctx.body;
        const identifier = requestKey(digest(verifier));
        // Taking the request out first lets only one of several guesses sent at once try it.
        const stored = await internalAdapter.consumeVerificationValue(identifier);
        if (!stored) throw invalidCode();
        const request = JSON.parse(stored.value) as Confirmed;
        if (code !== request.digits && digest(code) !== request.code) {
          const tries = request.tries - 1;
          if (tries) await internalAdapter.createVerificationValue({ identifier, value: JSON.stringify({ ...request, tries } satisfies Confirmed), expiresAt: stored.expiresAt });
          throw invalidCode();
        }
        // Signing out in the browser before the app redeems the code cancels it.
        const browser = await internalAdapter.findSession(request.session);
        if (!browser || browser.session.expiresAt <= new Date()) throw invalidCode();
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
