import type { SignInMethod } from "@waka/protocol/api";

import type { SocialLoginProvider } from "./google-callback-error";
import { loginHref, sanitizeNextPath } from "./post-auth-destination";
import type { SocialProviders } from "./social-providers";

const NATIVE_SIGN_IN = "/native-sign-in";
/** In the order in which the Waka app shows them. */
const METHODS = ["slack", "google", "apple", "microsoft", "aisa", "email"] as const satisfies readonly SignInMethod[];

/** The ways to sign in that the login page offers with these providers. The email form is always there. */
export function offeredMethods(providers: SocialProviders): SignInMethod[] {
  return METHODS.filter((method) => method === "email" || providers[method]);
}

/** Brings the Waka app back with the ways to sign in on its first screen (followLink in apps/client/src/session.ts). */
export const NATIVE_START_LINK = "waka://sign-in";

/** Whether the login page was opened to sign in to the Waka app. */
export const leadsToNativeSignIn = (query: URLSearchParams) => sanitizeNextPath(query.get("next"))?.split(/[?#]/)[0] === NATIVE_SIGN_IN;

/** Leads through the login page and back to the app's page. `method` stays out of `next`, so the way back does not carry it. */
export function nativeLoginHref({ challenge, state, method }: { challenge: string; state: string; method: string | null }): string {
  const login = loginHref(`${NATIVE_SIGN_IN}?${new URLSearchParams({ challenge, state })}`);
  return method ? `${login}&method=${encodeURIComponent(method)}` : login;
}

/**
 * The way to sign in that the person already chose in the Waka app, from the login page's query. It counts only on the
 * way to the app's page, where they still confirm the account: with any other `next`, a link could send whoever opens it
 * to a provider. After a sign-in that came back with an error, the person chooses again.
 */
export function chosenMethod(query: URLSearchParams): SignInMethod | null {
  if (query.has("error") || !leadsToNativeSignIn(query)) return null;
  return METHODS.find((method) => method === query.get("method")) ?? null;
}

/**
 * The provider that the login page starts by itself. Taking it also takes `method` out of the address, so it starts once:
 * Back, a reload and the second run of effects in development find the ordinary login page.
 */
export function takeChosenProvider(): SocialLoginProvider | null {
  const url = new URL(window.location.href);
  const method = url.pathname === "/login" ? chosenMethod(url.searchParams) : null;
  if (!method || method === "email") return null;
  url.searchParams.delete("method");
  window.history.replaceState(null, "", url);
  return method;
}
