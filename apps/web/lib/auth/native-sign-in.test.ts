import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { chosenMethod, leadsToNativeSignIn, nativeLoginHref, offeredMethods, takeChosenProvider } from "./native-sign-in";

const fromApp = { challenge: "c-1", state: "s_2" };
const plainLogin = "/login?next=%2Fnative-sign-in%3Fchallenge%3Dc-1%26state%3Ds_2";

/** A browser tab on one page of this site, with the parts of `window` that the login page uses. */
function openTab(path: string) {
  const tab = {
    location: new URL(path, "http://localhost"),
    history: { replaceState: (_state: unknown, _title: string, url: URL) => { tab.location = new URL(url); } },
  };
  Object.defineProperty(globalThis, "window", { value: tab, configurable: true });
  return { path: () => tab.location.pathname + tab.location.search };
}

afterEach(() => { Reflect.deleteProperty(globalThis, "window"); });

describe("the sign-in method chosen in the Setall app", () => {
  it("starts its provider once: Back and a reload find the ordinary login page", () => {
    for (const method of ["slack", "google", "apple", "microsoft", "aisa"]) {
      const tab = openTab(nativeLoginHref({ ...fromApp, method }));
      assert.equal(takeChosenProvider(), method);
      assert.equal(takeChosenProvider(), null, "the second run of effects in development");
      assert.equal(tab.path(), plainLogin);
      openTab(tab.path());
      assert.equal(takeChosenProvider(), null);
    }
  });

  it("does not come back with the person, who may then want another account", () => {
    const login = new URL(nativeLoginHref({ ...fromApp, method: "slack" }), "http://localhost");
    assert.equal(login.searchParams.get("next"), "/native-sign-in?challenge=c-1&state=s_2");
    assert.equal(nativeLoginHref({ ...fromApp, method: null }), plainLogin);
  });

  it("starts nothing after the provider returned an error", () => {
    for (const error of ["access_denied", "account_not_linked", "state_mismatch", ""]) {
      openTab(`${nativeLoginHref({ ...fromApp, method: "slack" })}&via=slack&error=${error}`);
      assert.equal(takeChosenProvider(), null, error);
    }
  });

  it("starts nothing unless the login page leads to the app's page", () => {
    const elsewhere = [
      "/chat", "/", "/api/slack/install", "/p/doc?next=/native-sign-in", "/native-sign-in-2", "/native-sign-in/", "/native-sign-in/x",
      "/native-sign-in/../chat", "/x/../native-sign-in", "/native-sign-in%3Fchallenge", "/Native-sign-in", "native-sign-in",
      "//native-sign-in", "//evil.example/native-sign-in", "https://evil.example/native-sign-in", "/\\evil.example/native-sign-in", "",
    ];
    for (const next of elsewhere) {
      for (const method of ["slack", "email"]) {
        const login = `/login?${new URLSearchParams({ next, method })}`;
        const tab = openTab(login);
        assert.equal(takeChosenProvider(), null, next);
        assert.equal(chosenMethod(new URL(login, "http://localhost").searchParams), null, next);
        assert.equal(tab.path(), login);
      }
    }
    const toApp = new URLSearchParams({ next: "/native-sign-in?challenge=c-1&state=s_2", method: "slack" });
    for (const path of ["/login?method=slack", `/join/token?${toApp}`, `/invite/id?${toApp}`, `/native-sign-in?${toApp}`]) {
      openTab(path);
      assert.equal(takeChosenProvider(), null, path);
    }
  });

  it("ignores a method it does not know", () => {
    for (const method of ["github", "Slack", "slack,google", "password", "constructor", " ", ""]) {
      openTab(nativeLoginHref({ ...fromApp, method }));
      assert.equal(takeChosenProvider(), null, method);
      assert.equal(chosenMethod(new URLSearchParams(window.location.search)), null, method);
    }
  });

  it("keeps the choice of email through a reload, because nothing starts by itself", () => {
    const login = nativeLoginHref({ ...fromApp, method: "email" });
    const tab = openTab(login);
    assert.equal(takeChosenProvider(), null);
    assert.equal(tab.path(), login);
    assert.equal(chosenMethod(new URLSearchParams(window.location.search)), "email");
  });
});

describe("the way back to the Setall app", () => {
  it("is there whenever the login page was opened for the app, also after an error", () => {
    const login = nativeLoginHref({ ...fromApp, method: "slack" });
    for (const [href, leads] of [[login, true], [`${login}&via=slack&error=access_denied`, true], ["/login", false], ["/login?next=/chat", false]] as const) {
      assert.equal(leadsToNativeSignIn(new URL(href, "http://localhost").searchParams), leads, href);
    }
  });
});

describe("offeredMethods", () => {
  it("lists the login page's providers in the app's order, and email always", () => {
    const none = { aisa: false, google: false, slack: false, microsoft: false, apple: false };
    assert.deepEqual(offeredMethods(none), ["email"]);
    assert.deepEqual(offeredMethods({ ...none, aisa: true, slack: true }), ["slack", "aisa", "email"]);
    assert.deepEqual(offeredMethods({ aisa: true, google: true, slack: true, microsoft: true, apple: true }), ["slack", "google", "apple", "microsoft", "aisa", "email"]);
  });
});
