/**
 * The browser that an app such as Instagram opens its links in. Google signs nobody in there, so a page has to send the
 * person on to the phone's own browser, which has none of the cookies of this one.
 */

/** The app around the page, for those that ads send people from. Null for any other, and in a real browser. */
export function hostApp(userAgent: string): "Instagram" | "Threads" | "Facebook" | null {
  if (userAgent.includes("Barcelona")) return "Threads";
  if (userAgent.includes("Instagram")) return "Instagram";
  return /\bFBA[NV]\b/.test(userAgent) && !/Messenger|Orca/.test(userAgent) ? "Facebook" : null;
}

/** The browser to send the person on to. Null where the page is in a real browser already. */
export function ownBrowser(userAgent: string): "Safari" | "Chrome" | null {
  if (/\b(?:iPhone|iPad|iPod)\b/.test(userAgent)) return userAgent.includes("Safari/") && !hostApp(userAgent) ? null : "Safari";
  return userAgent.includes("; wv)") || (userAgent.includes("Android") && hostApp(userAgent)) ? "Chrome" : null;
}

/**
 * A link that leaves the app for the phone's own browser, once the person presses it. None of these are documented, and an
 * app can stop them with its next version, so a page always offers to copy the address as well.
 */
export function leaveAppHref(url: string, userAgent: string): string {
  const { protocol, host, pathname, search } = new URL(url);
  if (ownBrowser(userAgent) === "Chrome") return `intent://${host}${pathname}${search}#Intent;scheme=${protocol.slice(0, -1)};package=com.android.chrome;end`;
  // Instagram stopped Safari's own scheme in 2025. It and Threads have one that opens the default browser.
  const app = { Instagram: "instagram", Threads: "barcelona", Facebook: null }[hostApp(userAgent) ?? "Facebook"];
  return app ? `${app}://extbrowser/?url=${encodeURIComponent(url)}` : `x-safari-${url}`;
}
