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

/** Decodes each ASCII escape on its own, so a stray % or another malformed escape cannot hide the rest from the check. */
function decodeAscii(value: string): string {
  return value.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

const namesOtherSite = (value: string) => value.includes("\\") || value.includes("://");

function isInternalPath(value: string): boolean {
  if (!value.startsWith("/") || value.startsWith("//") || namesOtherSite(value)) return false;
  if (CONTROL.test(value) || /\s/.test(value)) return false;
  const path = pathOnly(value);
  if (path === "/login" || path.startsWith("/login/")) return false;
  return true;
}

/**
 * Allow only site-local paths for post-sign-in redirects.
 * Reject protocol-relative URLs, backslashes, absolute URLs and values that decode to any of these. Drop /login
 * itself to avoid redirect loops. The query may carry a prompt, so encoded spaces, line breaks and percent signs in it are kept.
 */
export function sanitizeNextPath(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !isInternalPath(trimmed)) return null;
  const path = pathOnly(trimmed);
  const decoded = decodePath(path);
  if (!decoded || !isInternalPath(decoded)) return null;
  if (namesOtherSite(decodeAscii(decodeAscii(trimmed.slice(path.length))))) return null;
  return trimmed;
}

/** Console landing route. The public product page is at /. */
export const CONSOLE_HOME = "/chat";

/** Where Profile deletes the account (account-panel.tsx). */
export const DELETE_ACCOUNT_SECTION = "/account#delete";

/** Where someone who comes from an ad picks their first update. */
export const START_PATH = "/start";

export const SLACK_INSTALL_PATH = "/channels?install=slack";
/** Public Slack install for visitors without a team yet (app/api/slack/install). Works only when the deployment has a Slack app. */
export const SLACK_DIRECT_INSTALL_PATH = "/api/slack/install";
/** Team creation that leads on to `next` (create-team-form.tsx). */
export const createTeamHref = (next: string) => `/onboarding/org?next=${encodeURIComponent(next)}`;
export const SLACK_CREATE_TEAM_PATH = createTeamHref(SLACK_INSTALL_PATH);

export type PostAuthDestination = {
  path: string;
  activateOrganizationId: string | null;
  /** When the user has no teams and is headed for a deep link, create Default and activate it before opening path. */
  createTeam: boolean;
};

/**
 * Skip automatic team creation if the destination is an email invite, a reusable join link, the team creation page, the
 * way back to the Waka app, which asks where the team chats, or Profile, which opens without a team.
 */
function needsNoTeam(path: string): boolean {
  const bare = pathOnly(path);
  return bare.startsWith("/invite/") || bare.startsWith("/join/") || bare.startsWith("/welcome/") || bare === "/onboarding/org" || bare === "/native-sign-in" || bare === "/account";
}

/**
 * If no team exists, a plain sign-in opens the team creation page, which asks for the team's name and where the team
 * talks to Waka. Other deep links get a Default team so they open at once, except for invitations, join links,
 * team creation, Slack installation, the Waka app and Profile. Prefer a valid next. Otherwise activate the sole team and open the
 * workbench, keep the team the session has open, or show the picker for multiple teams.
 */
export function resolvePostAuthDestination(input: {
  next: string | null | undefined;
  organizations: readonly { id: string }[];
  /** The team this session already has open. Slack and Microsoft sign-in open the one the workspace is connected to. */
  activeOrganizationId?: string | null;
  allowCreateTeam?: boolean;
}): PostAuthDestination {
  const next = sanitizeNextPath(input.next);
  // Installing affects the whole team. Ask which team to use before showing the admin's install link.
  if (next === SLACK_INSTALL_PATH) {
    const count = input.organizations.length;
    return {
      path: count === 0 ? SLACK_CREATE_TEAM_PATH : count === 1 ? next : `/orgs?next=${encodeURIComponent(next)}`,
      activateOrganizationId: count === 1 ? input.organizations[0].id : null,
      createTeam: false,
    };
  }
  if (input.organizations.length === 0) {
    if (next && needsNoTeam(next)) return { path: next, activateOrganizationId: null, createTeam: false };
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
  if (input.organizations.some(({ id }) => id === input.activeOrganizationId)) {
    return { path: CONSOLE_HOME, activateOrganizationId: null, createTeam: false };
  }
  return { path: "/orgs", activateOrganizationId: null, createTeam: false };
}

export function loginHref(nextPath: string): string {
  return `/login?next=${encodeURIComponent(nextPath)}`;
}
