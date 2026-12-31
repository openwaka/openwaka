import { authBaseURL } from "./auth/origin";
import { requestHost } from "./docs-origin";

type Env = Record<string, string | undefined>;

/** Other systems call these: webhook senders and signed-in clients do not reliably follow a redirect. */
const DIRECT = /^\/(?:api|eve|oauth|\.well-known)(?:\/|$)/;

/** Slack opens these in a browser, where the sign-in cookie belongs to the current host. */
const SLACK_PAGE = /^\/api\/(?:slack\/(?:install|oauth\/callback)|auth\/callback\/slack)$/;

/** App hosts from before a domain change, from WAKA_PREVIOUS_APP_HOSTS. The current host never counts, so it cannot redirect to itself. */
export function previousAppHosts(env: Env = process.env): Set<string> {
  const current = new URL(authBaseURL(env)).host;
  const hosts = (env.WAKA_PREVIOUS_APP_HOSTS ?? "").split(",").map((host) => URL.parse(`https://${host.trim()}`)?.host);
  return new Set(hosts.filter((host): host is string => !!host && host !== current));
}

/** Where a page opened on a previous app host lives now, or null when the request is answered where it arrived. */
export function previousHostTarget(request: Request, env: Env = process.env): string | null {
  const { pathname, search } = new URL(request.url);
  if (!["GET", "HEAD"].includes(request.method) || (DIRECT.test(pathname) && !SLACK_PAGE.test(pathname))) return null;
  const host = URL.parse(`https://${requestHost(request)}`)?.host;
  return host && previousAppHosts(env).has(host) ? new URL(authBaseURL(env)).origin + pathname + search : null;
}
