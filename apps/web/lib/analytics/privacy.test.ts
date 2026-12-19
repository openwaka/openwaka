import assert from "node:assert/strict";
import { test } from "node:test";
import { consentedClick, GOOGLE_CLICK_SECONDS, landingClick, readClick } from "./google-click";
import { analyticsPath, sanitizeAnalyticsProperties } from "./privacy";

test("analytics removes OAuth parameters, invite tokens, document names, and titles", () => {
  const cleaned = sanitizeAnalyticsProperties({
    $current_url: "https://openwaka.com/join/private-token?code=oauth-secret#fragment",
    $pathname: "/docs/Confidential%20forecast.xlsx",
    $referrer: "https://mail.example.com/inbox/private?token=secret",
    $title: "Secret business document",
    $search_keyword: "private search",
    $set_once: { $initial_current_url: "https://openwaka.com/login?code=secret", $initial_referrer: "https://example.com/private", $initial_utm_source: "newsletter" },
    utm_source: "newsletter",
  });
  assert.deepEqual(cleaned, {
    $current_url: "https://openwaka.com/join/[id]",
    $pathname: "/docs/[id]",
    $referrer: "https://mail.example.com",
    $set_once: { $initial_current_url: "https://openwaka.com/login", $initial_referrer: "https://example.com", $initial_utm_source: "newsletter" },
    utm_source: "newsletter",
  });
});

test("unknown URLs are categorized without exporting arbitrary path segments", () => {
  assert.equal(analyticsPath("/zh/experts?ref=example"), "/zh/experts");
  assert.equal(analyticsPath("/overview?org=private"), "/overview");
  assert.equal(analyticsPath("/channels?slack=connected"), "/channels");
  assert.equal(analyticsPath("/bots?connect=whatsapp"), "/channels");
  assert.equal(analyticsPath("/channels/private-token"), "/channels/[id]");
  assert.equal(analyticsPath("/zh"), "/zh");
  assert.equal(analyticsPath("/pt-br/"), "/pt-br");
  for (const path of ["/slack", "/zh/slack", "/pt-br/slack", "/de/slack"]) {
    assert.equal(analyticsPath(path + "?state=private"), path);
  }
  assert.equal(analyticsPath("/channels?install=slack"), "/channels");
  // Old chat-app addresses only redirect.
  assert.equal(analyticsPath("/integrations"), "/integrations");
  assert.equal(analyticsPath("/zh/integrations?search=private"), "/zh/integrations");
  assert.equal(analyticsPath("/pt-br/integrations#directory"), "/pt-br/integrations");
  assert.equal(analyticsPath("/integrations/whatsapp"), "/other");
  assert.equal(analyticsPath("/zh/integrations/slack"), "/other");
  assert.equal(analyticsPath("/pt-br/solutions/agencies?utm_source=meta"), "/pt-br/solutions/agencies");
  assert.equal(analyticsPath("/product/competitor-ads"), "/other");
  assert.equal(analyticsPath("/product"), "/product");
  assert.equal(analyticsPath("/pricing"), "/pricing");
  assert.equal(analyticsPath("/zh/pricing"), "/zh/pricing");
  assert.equal(analyticsPath("/pt-br/pricing?utm_source=x"), "/pt-br/pricing");
  assert.equal(analyticsPath("/billing"), "/billing");
  assert.equal(analyticsPath("/sign-up?utm_source=hn"), "/sign-up");
  assert.equal(analyticsPath("/privacy"), "/privacy");
  assert.equal(analyticsPath("/zh/privacy"), "/zh/privacy");
  assert.equal(analyticsPath("/pt-br/terms"), "/pt-br/terms");
  assert.equal(analyticsPath("/zh/solutions/agencies"), "/zh/solutions/agencies");
  assert.equal(analyticsPath("/product/private-token"), "/other");
  assert.equal(analyticsPath("/zh/integrations/private-token"), "/other");
  assert.equal(analyticsPath("/integrations/private-token"), "/other");
  assert.equal(analyticsPath("/unexpected/private-token"), "/other");
  assert.equal(analyticsPath("/pages"), "/pages");
  assert.equal(analyticsPath("/p/2f6c1d4e-0000-4000-8000-000000000000?version=2"), "/p/[id]");
  assert.deepEqual(sanitizeAnalyticsProperties({ href: "javascript:secret", $current_url: "invalid" }), { href: "", $current_url: "" });
});

test("Google click IDs are allowed only in consented server conversions", () => {
  const now = Date.now();
  for (const key of ["gclid", "gbraid", "wbraid"] as const) {
    const click = landingClick(new URLSearchParams(`utm_medium=cpc&${key}=Ab_1-2`));
    assert.ok(click);
    const value = consentedClick(click, now);
    assert.deepEqual(readClick(value, new Date(now)), { [key]: "Ab_1-2", click_time: new Date(now).toISOString() });
    assert.equal(readClick(value, new Date(now - 1)), undefined);
    assert.equal(readClick(value, new Date(now + GOOGLE_CLICK_SECONDS * 1000)), undefined);
    assert.deepEqual(sanitizeAnalyticsProperties({
      [key]: "private", [`$session_entry_${key}`]: "private", $set_once: { [`$initial_${key}`]: "private" }, utm_source: "google",
    }), { $set_once: {}, utm_source: "google" });
  }
  assert.equal(landingClick(new URLSearchParams("gbraid=b&gclid=a"))?.id, "a");
  for (const query of ["gclid=x&gclid=y", "gclid=", "gbraid=bad%20id", "wbraid=" + "a".repeat(513), "via=test"]) {
    assert.equal(landingClick(new URLSearchParams(query)), undefined);
  }
  for (const value of ["", "bad", `${now}.user_id.x`, `${now}.gclid.<tag>`, `${now}.gbraid.a.b`]) {
    assert.equal(readClick(value, new Date(now)), undefined);
  }
});

test("analytics keeps chat and setup categories without prompts, fragments or unrecognized subpaths", () => {
  assert.equal(analyticsPath("/chat?prompt=confidential#secret"), "/chat");
  assert.equal(analyticsPath("/setup/?from=private"), "/setup");
  assert.equal(analyticsPath("/chat/private"), "/other");
  assert.equal(analyticsPath("/login?next=%2Fchat%3Fprompt%3Dsecret"), "/login");
  assert.deepEqual(sanitizeAnalyticsProperties({
    $current_url: "https://example.test/chat?prompt=private", $pathname: "/setup?code=private",
  }), { $current_url: "https://example.test/chat", $pathname: "/setup" });
});
