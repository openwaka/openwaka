import { createPrivateKey, sign } from "node:crypto";
import { APPLE_RELAY_DOMAINS, db, tables } from "@waka/db";
import type { AppleOptions } from "better-auth/social-providers";
import { and, eq } from "drizzle-orm";

const providerId = "apple";
/** Where Apple's own sign-in page posts the result from. */
export const APPLE_ORIGIN = "https://appleid.apple.com";
const NAMES = ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY"] as const;
const SECRET_SECONDS = 60 * 60;
const REVOKE_TIMEOUT_MS = 5_000;

type Env = Record<string, string | undefined>;
type AppleSettings = { clientId: string; teamId: string; keyId: string; privateKey: string };

/** Apple sign-in is registered and offered only when all four values are set. */
export function appleSignInSettings(env: Env = process.env): AppleSettings | null {
  const [clientId, teamId, keyId, privateKey] = NAMES.map((name) => env[name]?.trim());
  return clientId && teamId && keyId && privateKey ? { clientId, teamId, keyId, privateKey: privateKey.replaceAll("\\n", "\n") } : null;
}

/** Stops the server from starting with Apple half configured, which would otherwise show as a missing or failing button. */
export function validateAppleSignIn(env: Env = process.env): void {
  const missing = NAMES.filter((name) => !env[name]?.trim());
  if (missing.length === NAMES.length) return;
  const help = "See docs/deploy/env.md#sign-in-with-apple.";
  if (missing.length) throw new Error(`Sign in with Apple is half configured: ${missing.join(", ")} missing. Set all of ${NAMES.join(", ")}, or none. ${help}`);
  try {
    appleClientSecret(appleSignInSettings(env)!);
  } catch {
    throw new Error(`APPLE_PRIVATE_KEY is not the private key of a .p8 file from Apple. ${help}`);
  }
}

const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");

/** Apple takes a short-lived token signed with the team's key in place of a client secret. */
function appleClientSecret({ clientId, teamId, keyId, privateKey }: AppleSettings): string {
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("Apple keys are P-256");
  const at = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "ES256", kid: keyId })}.${encode({ iss: teamId, iat: at, exp: at + SECRET_SECONDS, aud: APPLE_ORIGIN, sub: clientId })}`;
  return `${body}.${sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

/** Better Auth's Apple provider with a secret that signs itself. */
export function appleSignInProvider(settings: AppleSettings): AppleOptions {
  return {
    clientId: settings.clientId,
    // Better Auth keeps these options for the life of the process and reads the secret on each use, so it never expires.
    get clientSecret() { return appleClientSecret(settings); },
    // Nothing here sends Apple's ID token by itself.
    disableIdTokenSignIn: true,
    // Apple may leave the address out after the first time. The account it belongs to is known by Apple's ID for the person.
    mapProfileToUser: async ({ sub, email }) => {
      if (email) return {};
      const owner = await db.query.account.findFirst({ where: { providerId, accountId: sub }, columns: {}, with: { user: { columns: { email: true } } } });
      return owner ? { email: owner.user.email, emailVerified: false } : {};
    },
  };
}

/** An address that Apple made up for someone who hides theirs. Apple forwards mail for it only from registered senders. */
export const isAppleRelayEmail = (email: string) => APPLE_RELAY_DOMAINS.some((domain) => email.toLowerCase().endsWith(`@${domain}`));

/**
 * Prepares to take back what the person allowed at Apple, which Apple asks of apps that delete accounts. Read it before the
 * account goes and call it after. Best effort: without the settings or a token, Apple keeps the app in the person's list.
 */
export async function appleRevocation(userId: string): Promise<() => Promise<void>> {
  const settings = appleSignInSettings();
  const { account } = tables;
  const rows = settings ? await db.select({ refresh: account.refreshToken, access: account.accessToken }).from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, providerId))) : [];
  return async () => {
    for (const { refresh, access } of rows) {
      const token = refresh ?? access;
      if (!settings || !token) continue;
      try {
        const response = await fetch(`${APPLE_ORIGIN}/auth/revoke`, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
          body: new URLSearchParams({
            client_id: settings.clientId, client_secret: appleClientSecret(settings), token, token_type_hint: refresh ? "refresh_token" : "access_token",
          }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      } catch {
        console.error(JSON.stringify({ event: "waka.apple_revoke.failed" }));
      }
    }
  };
}
