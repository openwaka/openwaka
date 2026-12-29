import { appBaseURL, authBaseURL } from "./auth/origin";

/**
 * A console path for a link that leaves the console, in an email or a chat app. It names the team, because whoever opens
 * it may have another one open. The console switches to that team when the page loads (hooks/use-me-org.ts).
 */
export function withOrg(path: string, organizationId: string): string {
  const url = new URL(path, "http://console.invalid");
  url.searchParams.set("org", organizationId);
  return url.pathname + url.search + url.hash;
}

/** A console path for an answer in a chat, given the chat's authenticator. Web chat has the team open already. */
export const chatPath = (path: string, organizationId: string, authenticator?: string) =>
  authenticator === "waka-web" ? path : withOrg(path, organizationId);

/** The same page as a link in a chat. Without a public address only the path is known. */
export function chatLink(path: string, organizationId: string, authenticator?: string, env: Record<string, string | undefined> = process.env): string {
  const page = chatPath(path, organizationId, authenticator);
  const base = appBaseURL(env);
  return base ? new URL(page, base).href : page;
}

/** The full address of a console page, for a link in a chat app or an email. */
export const consoleUrl = (path: string, organizationId: string, env = process.env) => new URL(withOrg(path, organizationId), authBaseURL(env)).href;

/** The list a page about one thing belongs to, or null. Another team does not have that thing, so switching teams opens its list. */
export function listOfPage(pathname: string): string | null {
  const [, section, first, second] = pathname.split("/");
  if (section === "connector" && second) return ["mcp", "api", "social", "ads"].includes(first!) ? "/connector" : `/connector/${first}`;
  if (section === "goals" && first === "new") return null;
  return first && ["reminders", "skills", "goals"].includes(section!) ? `/${section}` : null;
}
