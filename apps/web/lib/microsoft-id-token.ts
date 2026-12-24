import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import { z } from "zod";

export const MICROSOFT_AUTHORITY = "https://login.microsoftonline.com";
const issuerTemplate = MICROSOFT_AUTHORITY + "/{tenantid}/v2.0";
const personalTenant = "9188040d-6c67-4c5b-b112-36a304b66dad";

// The common JWKS also contains keys restricted to particular issuers. Only
// trust the shared organizational keys when verifying organizational ID tokens.
const keys = createRemoteJWKSet(new URL(MICROSOFT_AUTHORITY + "/common/discovery/v2.0/keys"), {
  async [customFetch](url, init) {
    const response = await fetch(url, init);
    if (!response.ok) return response;
    const set = z.object({ keys: z.array(z.looseObject({ issuer: z.string().optional() })) }).parse(await response.json());
    return Response.json({ keys: set.keys.filter(key => key.issuer === issuerTemplate) });
  },
});

/** Checks the signature, audience and age. The caller must also check the claims, starting with `isTeamsIssuer`. */
export async function verifyMicrosoftIdToken(idToken: string, appId: string) {
  const { payload } = await jwtVerify(idToken, keys, {
    // Allow small issuer clock differences without extending the browser login window.
    clockTolerance: 60,
    algorithms: ["RS256"], audience: appId, requiredClaims: ["exp", "iat"], maxTokenAge: 600,
  });
  return payload;
}

/** Where to send people to sign in: their own organization when only one is allowed, else any work account. */
export function microsoftSignInTenant(allowedTenants?: string[]) {
  return allowedTenants?.length === 1 ? allowedTenants[0]! : "organizations";
}

/** The token comes from the organization it names, which is not the personal-account one and is allowed. */
export function isTeamsIssuer({ tid, iss }: { tid: string; iss: string }, allowedTenants?: string[]) {
  const tenant = tid.toLowerCase();
  return iss === issuerTemplate.replace("{tenantid}", tid) && tenant !== personalTenant &&
    (allowedTenants === undefined || allowedTenants.includes(tenant));
}
