import { sanitizeNextPath } from "@/lib/auth/post-auth-destination";

const KEY = "waka_setup_destination";

/** Keeps the page an admin was opening when setup's required steps came first, for this tab. */
export function rememberSetupDestination(path: string): void {
  try {
    window.sessionStorage.setItem(KEY, path);
  } catch {
    // Storage may be blocked by the browser: setup then ends in chat.
  }
}

/** The page to open once setup is finished, or null. */
export function takeSetupDestination(): string | null {
  try {
    const path = sanitizeNextPath(window.sessionStorage.getItem(KEY));
    window.sessionStorage.removeItem(KEY);
    return path;
  } catch {
    return null;
  }
}
