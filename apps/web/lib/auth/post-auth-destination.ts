const CONTROL = /[\u0000-\u001f\u007f]/;

function decodePath(value: string): string | null {
  let current = value;
  for (let pass = 0; pass < 2; pass += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (decoded === current) return decoded;
    current = decoded;
  }
  return current;
}

function pathOnly(value: string): string {
  const end = value.search(/[?#]/);
  return end === -1 ? value : value.slice(0, end);
}

function isInternalPath(value: string): boolean {
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  if (value.includes("\\") || value.includes("://")) return false;
  if (CONTROL.test(value) || /\s/.test(value)) return false;
  const path = pathOnly(value);
  if (path === "/login" || path.startsWith("/login/")) return false;
  return true;
}

/**
 * Allow only site-local paths for post-sign-in redirects.
 * Reject protocol-relative URLs, backslashes, absolute URLs and values that decode to any of these. Drop /login
 * itself to avoid redirect loops.
 */
export function sanitizeNextPath(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !isInternalPath(trimmed)) return null;
  const decoded = decodePath(trimmed);
  if (!decoded || !isInternalPath(decoded)) return null;
  return trimmed;
}

/** Console landing route. The public product page is at /. */
export const CONSOLE_HOME = "/chat";

export type PostAuthDestination = {
  path: string;
  activateOrganizationId: string | null;
  /** When the user has no teams and is headed for a deep link, create Default and activate it before opening path. */
  createTeam: boolean;
};

/**
 * Skip automatic team creation if the destination is an email invite, a reusable join link or the team creation
 * page.
 */
function joinsOrCreatesTeam(path: string): boolean {
  const bare = pathOnly(path);
  return bare.startsWith("/invite/") || bare.startsWith("/join/") || bare === "/onboarding/org";
}

/**
 * If no team exists, a plain sign-in opens the team creation page, which asks for the team's name and where the team
 * talks to Waka. A deep link (next) instead gets a Default team so it opens at once, unless it is an invite, join link
 * or the team creation page. Then prefer a valid next. Otherwise activate the sole team (including a newly created one) and open the
 * workbench, or show the picker for multiple teams.
 */
export function resolvePostAuthDestination(input: {
  next: string | null | undefined;
  organizations: readonly { id: string }[];
  allowCreateTeam?: boolean;
}): PostAuthDestination {
  const next = sanitizeNextPath(input.next);
  if (input.organizations.length === 0) {
    if (next && joinsOrCreatesTeam(next)) return { path: next, activateOrganizationId: null, createTeam: false };
    if (input.allowCreateTeam === false) {
      return { path: "/onboarding/org", activateOrganizationId: null, createTeam: false };
    }
    if (!next || next === CONSOLE_HOME) return { path: "/onboarding/org", activateOrganizationId: null, createTeam: false };
    return { path: next, activateOrganizationId: null, createTeam: true };
  }
  if (next) return { path: next, activateOrganizationId: null, createTeam: false };
  if (input.organizations.length === 1) {
    return { path: CONSOLE_HOME, activateOrganizationId: input.organizations[0]?.id ?? null, createTeam: false };
  }
  return { path: "/orgs", activateOrganizationId: null, createTeam: false };
}

export function loginHref(nextPath: string): string {
  return `/login?next=${encodeURIComponent(nextPath)}`;
}
