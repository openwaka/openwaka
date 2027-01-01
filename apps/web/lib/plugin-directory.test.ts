import assert from "node:assert/strict";
import { test } from "node:test";
import type { CatalogListItem } from "@/components/connector-view";
import { pluginDirectory } from "./plugin-directory";
import { listedPlugins } from "./plugin-list";

const app = (service: string, active = 0): CatalogListItem => ({
  service, displayName: service, iconUrl: null, description: null, searchAliases: [],
  categoryIds: ["marketing"], accounts: { active, expired: 0, reconnecting: 0 },
});

test("the directory counts a service once and keeps separate connections even while off", () => {
  const shared = app("shop", 3);
  shared.accounts.expired = 1;
  const off = (kind: "mcp" | "custom_api"): CatalogListItem => ({
    ...app(kind + ":stock"), displayName: "Shop", custom: { kind, href: "/" + kind + "/stock" },
  });
  const services = [shared, off("mcp"), off("custom_api"), app("news")];
  const results = pluginDirectory(services, [], [], [], null, false);
  assert.deepEqual(results.added, services.slice(0, 3));
  assert.deepEqual(results.more, [services[3]]);
  assert.equal(results.total, 4);
  assert.equal(results.count("marketing"), 4);
});

test("a listed install replaces just its recommendation and remains searchable by its list metadata", () => {
  const listing = listedPlugins.find(p => p.id === "marketing")!;
  const linked = { id: "one", listed: listing.id, name: listing.packageName };
  const namesake = { id: "two", name: listing.packageName };
  const results = pluginDirectory([app("shop")], [linked], [], [listing], "marketing", true);
  assert.deepEqual(results.added, [linked]);
  assert.deepEqual(results.more, [app("shop")]);
  assert.equal(results.count("marketing"), 2);
  const manual = pluginDirectory([], [namesake], [namesake], [listing], null, false);
  assert.deepEqual(manual.added, [namesake]);
  assert.deepEqual(manual.more, [listing]);
});

test("name sorting mixes apps and plugins and keeps built-ins first", () => {
  const builtIn = { ...app("ready"), builtIn: true as const };
  const listing = listedPlugins.find(p => p.id === "marketing")!;
  const local = { id: "one", name: "A" };
  const rows = pluginDirectory([app("Z"), builtIn, app("A"), app("B", 1)], [local], [local], [listing], null, true);
  assert.deepEqual(rows.added, [builtIn, local, app("B", 1)]);
  assert.deepEqual(rows.more, [app("A"), listing, app("Z")]);
});
