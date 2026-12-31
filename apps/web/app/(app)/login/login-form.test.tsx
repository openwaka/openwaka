import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import { authClient } from "@/lib/auth/client";
import { nativeLoginHref } from "@/lib/auth/native-sign-in";
import { LocaleProvider } from "@/lib/i18n";
import { LoginForm } from "./login-form";

// A server render sees the session store as it starts. Let it start signed out, as after the page's first check.
const session = authClient.$store.atoms.session as unknown as { init: object };
session.init = { ...session.init, isPending: false };

function login(href: string, passwordSignIn = false) {
  const html = renderToStaticMarkup(
    <AppRouterContext.Provider value={{} as AppRouterInstance}>
      <SearchParamsContext.Provider value={new URL(href, "http://localhost").searchParams}>
        <LocaleProvider initialLocale="en">
          <LoginForm providers={{ aisa: true, google: true, slack: true, microsoft: true, apple: true }} legal={{ terms: null, privacy: null }} passwordSignIn={passwordSignIn} />
        </LocaleProvider>
      </SearchParamsContext.Provider>
    </AppRouterContext.Provider>,
  );
  return {
    providers: [...html.matchAll(/Continue with (Slack|Google|Apple|Microsoft Teams|AIsa)/g)].map((match) => match[1]),
    email: /<input[^>]*name="email"[^>]*>/.exec(html)?.[0] ?? "",
    alert: /role="alert"[^>]*>([^<]*)/.exec(html)?.[1],
    toApp: html.includes('href="waka://sign-in"'),
  };
}

const everyProvider = ["AIsa", "Google", "Slack", "Apple", "Microsoft Teams"];
const fromApp = (method: string) => nativeLoginHref({ challenge: "c", state: "s", method });

test("choosing email in the Setall app shows only the email form, focused", () => {
  for (const passwordSignIn of [false, true]) {
    const page = login(fromApp("email"), passwordSignIn);
    assert.deepEqual(page.providers, []);
    assert.match(page.email, /autofocus/i);
    assert.equal(page.toApp, true);
  }
});

test("every other address shows the ordinary login page", () => {
  for (const href of ["/login", fromApp("slack"), fromApp("github"), "/login?next=/chat&method=email", "/login?method=email"]) {
    const page = login(href);
    assert.deepEqual(page.providers, everyProvider, href);
    assert.doesNotMatch(page.email, /autofocus/i, href);
    assert.equal(page.alert, undefined, href);
    assert.equal(page.toApp, href.includes("native-sign-in"), href);
  }
});

test("a sign-in that came back with an error shows the ordinary login page with its message", () => {
  for (const [method, via, error, alert] of [
    ["slack", "slack", "access_denied", "Slack sign-in failed. Try again."], ["email", "slack", "access_denied", "Slack sign-in failed. Try again."],
    ["apple", "apple", "user_cancelled_authorize", "Apple sign-in failed. Try again."],
  ] as const) {
    const page = login(`${fromApp(method)}&via=${via}&error=${error}`);
    assert.deepEqual(page.providers, everyProvider);
    assert.equal(page.alert, alert);
    assert.equal(page.toApp, true);
  }
});
