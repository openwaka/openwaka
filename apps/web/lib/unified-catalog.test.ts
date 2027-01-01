import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, it } from "node:test";

import type { CatalogList, CatalogListItem } from "@/components/connector-view";
import { DICTIONARY, type TranslationKey } from "@/lib/i18n";
import { platformOf, platformSources, PLATFORMS } from "@/lib/integration-platforms";
import { isIntegrations, platformAccounts, unifyCatalog, type Integrations } from "@/lib/unified-catalog";

const t = (key: TranslationKey) => DICTIONARY.en[key];
const none = { active: 0, reconnecting: 0, expired: 0 };
const app = (service: string, extra: Partial<CatalogListItem> = {}): CatalogListItem => ({
  service, displayName: service, iconUrl: null, description: null, searchAliases: [], categoryIds: ["productivity"],
  accounts: { ...none, team: none, shared: none, personal: none }, ...extra,
});
const catalog: CatalogList = {
  runtime: "ready", canManage: true,
  categories: [{ id: "productivity", displayName: "Productivity", count: 9 }, { id: "empty", displayName: "Empty", count: 1 }],
  services: ["gmail", "aisa", "tiktok_shop", "tiktok_business", "reddit", "instagram", "tiktok_business_mcp", "googleads", "meta", "linkedin", "linkedin_community", "twitter", "youtube"]
    .map((service) => app(service)),
};
const integrations: Integrations = {
  canManage: true, aisaTurnLimitMicros: 300_000, aisaPricing: null, unavailable: [],
  accounts: [
    { source: "aisa_data", targetId: "aisa", status: "active" },
    { source: "social", targetId: "acc_1", platform: "tiktok", label: "@acme", status: "active" },
    { source: "ads", targetId: "adc_1", platform: "tiktok", label: "Acme Ads", status: "expired" },
    { source: "mcp", targetId: "srv", label: "Wiki", status: "disabled" },
    { source: "custom_api", targetId: "api", label: "Orders", status: "active" },
  ],
};
const ids = (list: CatalogList) => list.services.map(({ service }) => service);

describe("platformOf", () => {
  it("gives every service of a platform the same card and leaves the rest alone", () => {
    const of = (name: string) => platformOf(name)?.id ?? null;
    assert.deepEqual(["tiktok_business", "tiktok_business_mcp", "linkedin_community", "googleads", "twitter", "facebook", "meta"].map(of),
      ["tiktok", "tiktok", "linkedin", "googleads", "twitter", "meta", "meta"]);
    assert.deepEqual(["tiktok_shop", "reddit", "gmail", "googlesheets", "aisa", "microsoft_teams"].map(of), [null, null, null, null, null, null]);
  });

  it("puts ad accounts on their platform, also where the name alone means a social account", () => {
    assert.equal(platformOf("instagram", "ads")?.id, "meta");
    assert.equal(platformOf("facebook", "social")?.id, "meta");
    assert.equal(platformOf("google", "ads")?.id, "googleads");
    assert.equal(platformOf("reddit", "ads")?.id, "reddit_ads");
  });

  it("resolves every platform by its own address, prefers the social sign-in and has an icon", () => {
    for (const platform of PLATFORMS) {
      assert.equal(platformOf(platform.id)?.id, platform.id);
      assert.ok(existsSync(`public${platform.icon}`), platform.icon);
      for (const source of platformSources(platform)) assert.equal(platformOf(platform[source]!, source)?.id, platform.id);
    }
    assert.deepEqual(platformSources(platformOf("tiktok")!), ["social", "ads"]);
    assert.deepEqual(platformSources(platformOf("googleads")!), ["ads"]);
  });
});

describe("unifyCatalog", () => {
  it("shows Asaas once, and only for a team that has it", () => {
    const list = { ...catalog, services: [...catalog.services, app("asaas")] };
    const card = (accounts: Integrations["accounts"]) => unifyCatalog(list, { ...integrations, accounts: [...integrations.accounts, ...accounts] }, t).services.filter(({ service }) => service === "asaas");
    assert.equal(card([])[0].description, null);
    for (const [status, active] of [["available", 0], ["active", 1]] as const) {
      const cards = card([{ source: "asaas", targetId: "asaas", status }]);
      assert.deepEqual(cards.map(({ accounts, categoryIds }) => [accounts.active, categoryIds]), [[active, ["finance"]]]);
    }
  });

  const list = unifyCatalog(catalog, integrations, t);

  it("shows AIsa first, one card per platform and what the team added", () => {
    assert.deepEqual(ids(list), ["aisa", "gmail", "tiktok_shop", "tiktok", "reddit", "instagram", "googleads", "meta", "linkedin", "twitter", "youtube",
      "pinterest", "threads", "google_business_profile", "microsoft_ads", "reddit_ads", "mcp:srv", "custom_api:api"]);
    assert.equal(list.services[0]!.builtIn, true);
    assert.equal(new Set(ids(list)).size, list.services.length);
  });

  it("adds up the accounts of every provider and keeps their scope", () => {
    const own = { active: 1, reconnecting: 0, expired: 0 };
    const services = catalog.services.map((item) => item.service === "tiktok_business" ? { ...item, accounts: { ...own, team: none, department: none, shared: none, personal: own } } : item);
    const tiktok = unifyCatalog({ ...catalog, services }, integrations, t).services.find(({ service }) => service === "tiktok")!;
    assert.deepEqual(tiktok.accounts, { active: 2, reconnecting: 0, expired: 1, team: { active: 1, reconnecting: 0, expired: 1 }, department: none, shared: none, personal: own });
    assert.ok(tiktok.searchAliases.includes("tiktok_business"));
  });

  it("keeps the same cards and known connections while only affected platform totals are incomplete", () => {
    const loading = unifyCatalog(catalog, { ...integrations, unavailable: ["social", "ads"] }, t, true);
    assert.deepEqual(unifyCatalog(catalog, integrations, t, true), list, "refreshing complete lists keeps the known counts");
    const partial = unifyCatalog(catalog, { ...integrations, unavailable: ["social"] }, t);
    assert.deepEqual(ids(loading), ids(list));
    assert.deepEqual(ids(partial), ids(list));
    const state = (catalog: CatalogList, service: string) => catalog.services.find(item => item.service === service)?.accountState;
    assert.equal(state(loading, "instagram"), "loading");
    assert.equal(state(loading, "googleads"), "loading");
    assert.equal(state(loading, "gmail"), undefined);
    assert.equal(state(partial, "instagram"), "unavailable");
    assert.equal(state(partial, "tiktok"), "unavailable");
    assert.equal(state(partial, "googleads"), undefined);
    assert.equal(state(list, "instagram"), undefined);
  });

  it("counts categories from the cards it shows and drops empty ones", () => {
    const count = (id: string) => list.categories.find((category) => category.id === id)?.count;
    assert.equal(count("empty"), undefined);
    for (const { id, count } of list.categories) assert.equal(count, list.services.filter(({ categoryIds }) => categoryIds.includes(id)).length, id);
    assert.equal(count("data"), 1);
    assert.ok(count("social")! > 5);
  });

  it("links custom integrations to their own page and says why one does not work", () => {
    const [server, api] = list.services.slice(-2);
    assert.deepEqual(server!.custom, { kind: "mcp", href: "/connector/mcp/srv", note: "mcpDisabled" });
    assert.equal(server!.accounts.active, 0);
    assert.equal(api!.custom!.href, "/connector/api/api");
    assert.equal(api!.accounts.active, 1);
  });

  it("leaves the platforms to the app catalog without AIsa", () => {
    const off = unifyCatalog({ ...catalog, runtime: "unconfigured" }, { ...integrations, accounts: [{ source: "aisa_data", targetId: "aisa", status: "disabled" }] }, t);
    assert.deepEqual(ids(off), ids(catalog).filter((id) => id !== "aisa"));
    assert.equal(off.runtime, "unconfigured");
  });

  it("offers AIsa and its platforms where the app catalog is not set up", () => {
    const only = unifyCatalog({ runtime: "unconfigured", canManage: true, categories: [], services: [] }, integrations, t);
    assert.equal(only.runtime, "ready");
    assert.deepEqual(ids(only).slice(0, PLATFORMS.length + 1), ["aisa", ...PLATFORMS.map(({ id }) => id)]);
  });
});

describe("platformAccounts", () => {
  it("lists a platform's accounts from every provider", () => {
    const account = { source: "oomol" as const, service: "tiktok_business", targetId: "row", label: "Old", status: "active" as const, accessScope: "personal" as const, sharedBy: null };
    const shop = { ...account, service: "tiktok_shop", targetId: "shop" };
    const found = platformAccounts({ ...integrations, accounts: [...integrations.accounts, account, shop] }, platformOf("tiktok")!);
    assert.deepEqual(found.map(({ targetId }) => targetId), ["acc_1", "adc_1", "row"]);
  });
});

it("checks the shape of the response", () => {
  assert.equal(isIntegrations(integrations), true);
  for (const bad of [null, {}, { accounts: [] }, { error: "not_found" }]) assert.equal(isIntegrations(bad), false);
});
