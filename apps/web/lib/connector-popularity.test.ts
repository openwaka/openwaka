import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { byPopularity, POPULAR_SERVICES } from "./connector-popularity";
import { isHiddenCatalogService } from "./connector-connect-mode";

const card = (service: string, displayName: string) => ({ service, displayName });

describe("connector popularity", () => {
  it("puts listed services first in list order, then the rest by name", () => {
    const sorted = [
      card("zz_unlisted", "Alpha CRM"), card("17track", "17TRACK"), card("aa_unlisted", "Zeta CRM"),
      card("notion", "Notion"), card("gmail", "Gmail"),
    ].sort(byPopularity);
    assert.deepEqual(sorted.map((item) => item.service), ["gmail", "notion", "17track", "zz_unlisted", "aa_unlisted"]);
  });

  it("lists each service once and excludes hidden chat-app connectors", () => {
    assert.equal(new Set(POPULAR_SERVICES).size, POPULAR_SERVICES.length);
    assert.deepEqual(POPULAR_SERVICES.filter(isHiddenCatalogService), []);
  });
});
