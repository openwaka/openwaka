/**
 * A console path for a link that leaves the console, in an email or a chat app. It names the team, because whoever opens
 * it may have another one open. The console switches to that team when the page loads (hooks/use-me-org.ts).
 */
export function withOrg(path: string, organizationId: string): string {
  const url = new URL(path, "http://console.invalid");
  url.searchParams.set("org", organizationId);
  return url.pathname + url.search + url.hash;
}
