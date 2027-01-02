import assert from "node:assert/strict";
import { test } from "node:test";

import { catalogApp, pluginProviders, skillPlatform, platformState } from "./skill-accounts";
import type { Integrations } from "./unified-catalog";

const team: Integrations = {
  accounts: [
    { source: "ads", platform: "google", status: null, label: "Search", targetId: "1" },
    { source: "ads", platform: "tiktok", status: "expired", label: "Promotions", targetId: "2" },
    { source: "social", platform: "tiktok", status: "active", label: "Store", targetId: "3" },
    { source: "oomol", service: "meta", status: "active", label: "Legacy", targetId: "4", sharedBy: null, accessScope: "personal" },
  ],
  canManage: false, unavailable: [], aisaTurnLimitMicros: 0, aisaPricing: null,
};

test("match visible accounts by platform AND purpose, including existing app connections", () => {
  assert.equal(platformState(skillPlatform("google_ads")!, team), "connected");
  assert.equal(platformState(skillPlatform("tiktok")!, team), "connected");
  assert.equal(platformState(skillPlatform("tiktok_ads")!, team), "admin");
  assert.equal(platformState(skillPlatform("tiktok_business")!, { ...team, canManage: true }), team.accounts[1]);
  assert.equal(platformState(skillPlatform("meta_ads")!, team), "connected");
  assert.equal(platformState(skillPlatform("facebook")!, team), "admin");
});

test("reconnect a single expired social identity and let admins choose among several", () => {
  const old = { source: "social" as const, platform: "twitter", label: "Store", targetId: "shop", status: "expired" };
  const admin = { ...team, accounts: [...team.accounts, old], canManage: true };
  const target = skillPlatform("x")!;
  assert.equal(platformState(target, admin), old);
  assert.equal(platformState(target, { ...admin, canManage: false }), "admin");
  admin.accounts.push({ ...old, targetId: "other" });
  assert.equal(platformState(target, admin), "choose");
  admin.accounts.push({ ...old, targetId: "active", status: "active" });
  assert.equal(platformState(target, admin), "connected");
});

test("a failed source lookup does not invite a duplicate connection or suppress the other source", () => {
  const partial: Integrations = { ...team, canManage: true, unavailable: ["ads"] };
  assert.equal(platformState(skillPlatform("linkedin_ads")!, partial), "unavailable");
  assert.equal(platformState(skillPlatform("linkedin")!, partial), "connect");
  assert.equal(platformState(skillPlatform("tiktok")!, partial), "connected");
});

test("catalog apps and unknown tokens do not supply a platform sign-in target", () => {
  for (const id of ["gmail", "tiktok_shop", "reddit", "google_ads/unlisted", "https://example.test", "unknown"]) {
    assert.equal(skillPlatform(id), null);
  }
});

test("without a dedicated sign-in the app catalog must still match the purpose", () => {
  const services = new Map(["tiktok", "meta", "googleads", "gmail"].map(id => [id, id]));
  assert.equal(catalogApp("tiktok_ads", services), undefined);
  assert.equal(catalogApp("facebook", services), undefined);
  assert.equal(catalogApp("google_ads", services), "googleads");
  assert.equal(catalogApp("gmail", services), "gmail");
  services.set("tiktok_business", "ads");
  assert.equal(catalogApp("tiktok_ads", services), "ads");
  assert.equal(catalogApp("tiktok", services), "tiktok");
});

test("a plugin shows one account row for aliases in either order without merging social and ad accounts", () => {
  const apps = new Map([["googleads", "/connector/googleads"], ["google_ads", "/connector/google_ads"]]);
  for (const names of [["google_ads", "googleads"], ["googleads", "google_ads"]]) {
    const providers = pluginProviders([...names, "facebook", "meta_ads", "gmail", "gmail", "other", "other", "other_ads"]);
    assert.deepEqual(providers, ["googleads", "facebook", "meta_ads", "gmail", "other", "other_ads"]);
    assert.equal(catalogApp(providers[0], apps), "/connector/googleads");
    assert.deepEqual(providers.slice(0, 3).map(name => platformState(skillPlatform(name)!, team)), ["connected", "admin", "connected"]);
  }
  assert.deepEqual(pluginProviders(["facebook_ads", "meta_ads"]), pluginProviders(["meta_ads", "facebook_ads"]));
});
