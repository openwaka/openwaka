import { getAuth } from "./auth";

/**
 * Resolve the authenticated user id for an API request.
 *
 * 1. Better Auth session cookie (`auth.api.getSession`) — the only path in production.
 * 2. Dev-only escape hatch: when NODE_ENV !== "production" AND WAKA_DEV_HEADER_AUTH=1,
 *    accept `x-waka-user-id` (or fall back to server-only WAKA_DEV_DEMO_USER_ID).
 *    Never enabled in production, regardless of the flag.
 */
export type SessionUserResolver = (request: Request) => Promise<string | null>;

async function betterAuthSessionUserId(request: Request): Promise<string | null> {
  try {
    const session = await (await getAuth()).api.getSession({ headers: request.headers });
    return session?.user?.id ?? null;
  } catch {
    return null;
  }
}

let sessionResolver: SessionUserResolver = betterAuthSessionUserId;

/** Test hook: override the session lookup (pass undefined to restore). */
export function setSessionResolverForTests(resolver?: SessionUserResolver) {
  sessionResolver = resolver ?? betterAuthSessionUserId;
}

/** Resolve only the signed app session, independently of any cookies in the web view. */
export function resolveAppSessionUserId(request: Request) {
  const authorization = request.headers.get("authorization");
  if (!authorization || !/^Bearer +\S+$/i.test(authorization)) return null;
  return sessionResolver(new Request(request.url, { headers: { authorization } }));
}

export type ActiveOrganizationResolver = (request: Request) => Promise<string | null>;

async function betterAuthActiveOrganizationId(request: Request): Promise<string | null> {
  try {
    const session = await (await getAuth()).api.getSession({ headers: request.headers });
    const id = session?.session?.activeOrganizationId;
    return typeof id === "string" && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

/** The session of the request itself. Its id signs nobody in, unlike its token, which stays here. */
export async function resolveSession(request: Request): Promise<{ id: string; userId: string } | null> {
  try {
    const signedIn = await (await getAuth()).api.getSession({ headers: request.headers });
    return signedIn && { id: signedIn.session.id, userId: signedIn.user.id };
  } catch {
    return null;
  }
}

let activeOrgResolver: ActiveOrganizationResolver = betterAuthActiveOrganizationId;

/** Test hook: override Better Auth session.activeOrganizationId (pass undefined to restore). */
export function setActiveOrgResolverForTests(resolver?: ActiveOrganizationResolver) {
  activeOrgResolver = resolver ?? betterAuthActiveOrganizationId;
}

export async function resolveActiveOrganizationId(request: Request): Promise<string | null> {
  return activeOrgResolver(request);
}

export type ActiveOrgSwitcher = (request: Request, userId: string, organizationId: string) => Promise<void>;

async function betterAuthSwitchActiveOrganization(request: Request, userId: string, organizationId: string): Promise<void> {
  try {
    const auth = await getAuth();
    const session = await auth.api.getSession({ headers: request.headers });
    if (session?.user?.id !== userId || session.session?.activeOrganizationId === organizationId) return;
    await auth.api.setActiveOrganization({ headers: request.headers, body: { organizationId } });
  } catch {
    // Ignore when no live Better Auth session cookie is present (e.g. unit tests) or switch fails.
  }
}

let activeOrgSwitcher: ActiveOrgSwitcher = betterAuthSwitchActiveOrganization;

/** Test hook: observe or override active organization switches (pass undefined to restore). */
export function setActiveOrgSwitcherForTests(switcher?: ActiveOrgSwitcher) {
  activeOrgSwitcher = switcher ?? betterAuthSwitchActiveOrganization;
}

/** Switch the signed-in session's active organization when it differs from the requested team. */
export async function ensureActiveOrganization(request: Request, userId: string, organizationId: string): Promise<void> {
  await activeOrgSwitcher(request, userId, organizationId);
}

export function isDevHeaderAuthEnabled(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  const flag = process.env.WAKA_DEV_HEADER_AUTH;
  return flag === "1" || flag === "true";
}

let warned = false;

export async function resolveRequestUserId(request: Request): Promise<string | null> {
  const fromSession = await sessionResolver(request);
  if (fromSession) return fromSession;

  if (!isDevHeaderAuthEnabled()) return null;
  if (!warned) {
    warned = true;
    console.warn(
      "[waka] WAKA_DEV_HEADER_AUTH=1: trusting x-waka-user-id / WAKA_DEV_DEMO_USER_ID. INSECURE — dev only.",
    );
  }
  const header = request.headers.get("x-waka-user-id")?.trim();
  if (header) return header;
  const demo = process.env.WAKA_DEV_DEMO_USER_ID?.trim();
  return demo || null;
}
