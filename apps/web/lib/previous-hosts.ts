import { appBaseURL, authBaseURL } from "./auth/origin";
import { requestHost } from "./docs-origin";

type Env = Record<string, string | undefined>;

/** Other systems call these: webhook senders and signed-in clients do not reliably follow a redirect. */
const DIRECT = /^\/(?:api|eve|oauth|\.well-known)(?:\/|$)/;

/** Slack opens these in a browser, where the sign-in cookie belongs to the current host. */
const SLACK_PAGE = /^\/api\/(?:slack\/(?:install|oauth\/callback)|auth\/callback\/slack)$/;

/** Links people open from old messages. Only a click moves: a signed-in client that fetches a file is still answered here. */
const OPENED_LINK = /^\/api\/(?:orgs\/[^/]+\/files\/|sites\/[^/]+\/open$)/;

/** App hosts from before a domain change, from WAKA_PREVIOUS_APP_HOSTS. The current host never counts, so it cannot redirect to itself. */
export function previousAppHosts(env: Env = process.env): Set<string> {
  const current = new URL(authBaseURL(env)).host;
  const hosts = (env.WAKA_PREVIOUS_APP_HOSTS ?? "").split(",").map((host) => URL.parse(`https://${host.trim()}`)?.host);
  return new Set(hosts.filter((host): host is string => !!host && host !== current));
}

/** The origin a client of ours is registered under: a previous app host keeps its own, any other host gets the current one. */
export function registeredOrigin(request: Request, env: Env = process.env): string | undefined {
  const host = URL.parse(`https://${requestHost(request)}`)?.host;
  return host && previousAppHosts(env).has(host) ? `https://${host}` : appBaseURL(env);
}

/** A link saved before a domain change, on the current host. Any other link stays as it is. */
export function currentLink(link: string, env: Env = process.env): string {
  const url = URL.parse(link);
  return url && previousAppHosts(env).has(url.host) ? new URL(authBaseURL(env)).origin + url.pathname + url.search + url.hash : link;
}

/** Where a page opened on a previous app host lives now, or null when the request is answered where it arrived. */
export function previousHostTarget(request: Request, env: Env = process.env): string | null {
  const { pathname, search } = new URL(request.url);
  if (!["GET", "HEAD"].includes(request.method)) return null;
  const opened = request.headers.get("sec-fetch-mode") === "navigate" && OPENED_LINK.test(pathname);
  if (DIRECT.test(pathname) && !SLACK_PAGE.test(pathname) && !opened) return null;
  const host = URL.parse(`https://${requestHost(request)}`)?.host;
  return host && previousAppHosts(env).has(host) ? new URL(authBaseURL(env)).origin + pathname + search : null;
}
