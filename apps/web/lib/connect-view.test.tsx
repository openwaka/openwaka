import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import { ConnectRequestView, type ConnectRequest } from "@/app/(app)/connect/connect-view";
import { DICTIONARY, LocaleProvider } from "@/lib/i18n";
import { LOCALES, type Locale } from "@/lib/locale";

const request: ConnectRequest = {
  token: "token", kind: "connector", scope: "personal", chooseScope: true, memberName: "Mia", orgName: "Acme", service: "linear", serviceName: "Linear",
  iconUrl: null, account: null, usable: [], takenNames: [], mode: "oauth", adminRequired: false,
};

const render = (locale: Locale, fields: Partial<ConnectRequest>) => renderToStaticMarkup(
  <AppRouterContext.Provider value={{} as AppRouterInstance}>
    <LocaleProvider initialLocale={locale}><ConnectRequestView request={{ ...request, ...fields }} /></LocaleProvider>
  </AppRouterContext.Provider>,
);

test("a link from a Slack channel says above its sign-in button that everyone there sees the results", () => {
  for (const locale of LOCALES) {
    const copy = DICTIONARY[locale];
    const html = render(locale, { inRoom: true });
    const notice = html.indexOf(copy.connectRoomResults);
    assert.ok(notice > html.indexOf(`name="scope"`) && notice < html.indexOf(`type="submit"`), locale);
    assert.ok(render(locale, { inRoom: true, chooseScope: false }).includes(copy.connectRoomResults));
    assert.ok(!render(locale, {}).includes(copy.connectRoomResults));
  }
});

test("connecting an account for the whole team says teammates can see everything in it, and names codes and resets for a mailbox", () => {
  for (const locale of LOCALES) {
    const { connectorAccessSeesAll: all, connectorAccessSeesAllMail: mail } = DICTIONARY[locale];
    for (const chooseScope of [true, false]) {
      assert.ok(render(locale, { scope: "team", chooseScope }).includes(all), locale);
      const gmail = render(locale, { scope: "team", chooseScope, service: "gmail", serviceName: "Gmail" });
      assert.ok(gmail.includes(mail), locale);
    }
    for (const service of ["linear", "gmail"]) for (const text of [all, mail]) assert.ok(!render(locale, { service }).includes(text), locale);
  }
});

test("an account that lacks a permission says what to do on the page: approve everything, or enter a key that has it", () => {
  const credentials: ConnectRequest["credentials"] = { methods: ["api_key"], apiKeyLabel: null, apiKeyDescription: null, apiKeyFields: [], customFields: [] };
  for (const locale of LOCALES) {
    const text = (key: "connectScopeMissingAccess" | "connectScopeMissingKeyAccess") => DICTIONARY[locale][key].replace("{label}", "Work");
    const signIn = render(locale, { account: "Work", missingAccess: true });
    assert.ok(signIn.includes(text("connectScopeMissingAccess")) && !signIn.includes(text("connectScopeMissingKeyAccess")), locale);
    const key = render(locale, { account: "Work", missingAccess: true, mode: "credentials", credentials });
    assert.ok(key.includes(text("connectScopeMissingKeyAccess")) && !key.includes(text("connectScopeMissingAccess")), locale);
  }
});

test("a service without a sign-in page takes its key on the link's own page", () => {
  const field = { key: "region", label: "Region", required: true, secret: false };
  const credentials: ConnectRequest["credentials"] = {
    methods: ["api_key"], apiKeyLabel: "Access token", apiKeyDescription: "Found under Settings", apiKeyFields: [field], customFields: [],
  };
  for (const locale of LOCALES) {
    const copy = DICTIONARY[locale];
    const html = render(locale, { mode: "credentials", credentials });
    assert.match(html, /<input[^>]*type="password"[^>]*id="credential-api-key"|<input[^>]*id="credential-api-key"[^>]*type="password"/);
    for (const text of ["Access token", "Found under Settings", "Region", `name="label"`, `name="scope"`]) assert.ok(html.includes(text), text);
    assert.ok(!html.includes(copy.connectUnavailable) && !html.includes(`action="/api/connect/start"`), locale);
    // The key must never end up in an address, even before the page's script runs.
    assert.match(html, /<form[^>]*method="post"/);
    // Whoever still has to sign in to Waka does that before typing a key.
    const team = render(locale, { mode: "credentials", credentials, scope: "team", teamNeedsSignIn: true });
    assert.ok(!team.includes("credential-api-key") && team.includes(copy.connectSignInToContinue), locale);
    // A reconnect keeps the account's name and scope.
    const again = render(locale, { mode: "credentials", credentials, account: "Mia's Linear" });
    assert.ok(again.includes("credential-api-key") && !again.includes(`name="label"`), locale);
  }
});

test("personal and reconnect pages always name the target team and a different login only offers a switch", () => {
  for (const locale of LOCALES) {
    for (const config of [{ chooseScope: false }, { chooseScope: true }, { account: "Main" }, { scope: "team" as const, account: "Sales" }]) {
      const view = render(locale, config);
      assert.match(view, /Acme/);
      const blocked = render(locale, { ...config, signedInAsOther: true, signInRequired: true });
      assert.match(blocked, /Acme/);
      assert.ok(blocked.includes(DICTIONARY[locale].inviteSwitchAccount));
      assert.doesNotMatch(blocked, /<form |name="label"|type="password"/);
    }
  }
});
