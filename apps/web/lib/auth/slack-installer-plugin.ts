import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth";
import { z } from "zod";

/**
 * `auth.api.signInSlackInstaller`: sign in the person who just added Waka from Slack, creating their account on a first
 * install. Better Auth has no sign-in for an identity the server verified itself, so this runs its own user and session
 * writes inside one of its endpoints. Database hooks (welcome email, `waka_signed_up`, Dub) then see the request, and the
 * session cookie is signed as everywhere else.
 *
 * Server-only: it has no path and never reaches the HTTP router. It trusts its input, so the caller must have checked the
 * installer with Slack (`slack-oauth.ts`), or the link with which a member goes on in another browser (`chat-connect.ts`).
 */
export function slackInstallerPlugin() {
  return {
    id: "slack-installer",
    endpoints: {
      signInSlackInstaller: createAuthEndpoint.serverOnly({
        method: "POST",
        requireHeaders: true,
        body: z.object({
          /** Names the sign-up method for `waka_signed_up` (auth.ts); this endpoint has no provider callback path. */
          provider: z.literal("slack"),
          account: z.union([
            z.object({ userId: z.string(), /** Signed in before, in another browser: this is not a recent sign-in then. */ signedInAt: z.date().optional() }),
            z.object({ email: z.string(), name: z.string(), timeZone: z.string().nullable(), locale: z.string().nullable() }),
          ]),
          organizationId: z.string().optional(),
        }),
      }, async (ctx) => {
        const { account, organizationId } = ctx.body;
        const { internalAdapter } = ctx.context;
        const user = "userId" in account
          ? await internalAdapter.findUserById(account.userId)
          : await internalAdapter.createUser({ ...account, emailVerified: true }, { method: "oauth", oauth: { providerId: "slack" } });
        if (!user) throw new APIError("UNAUTHORIZED");
        const active = organizationId ? { activeOrganizationId: organizationId } : {};

        const current = await getSessionFromCtx(ctx);
        if (current?.user.id === user.id) {
          if (organizationId) await internalAdapter.updateSession(current.session.token, active);
          return { userId: user.id, newSessionToken: null };
        }
        const signedInAt = "userId" in account ? account.signedInAt : undefined;
        const session = await internalAdapter.createSession(user.id, false, { ...active, ...(signedInAt ? { createdAt: signedInAt } : {}) });
        await setSessionCookie(ctx, { session, user }, false);
        return { userId: user.id, newSessionToken: session.token };
      }),
    },
  } satisfies BetterAuthPlugin;
}
