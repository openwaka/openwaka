import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { byPopularity, POPULAR_SERVICES } from "./connector-popularity";

const card = (service: string, displayName: string) => ({ service, displayName });

describe("connector popularity", () => {
  it("puts listed services first in list order, then the rest by name", () => {
    const sorted = [
      card("zz_unlisted", "Alpha CRM"), card("17track", "17TRACK"), card("aa_unlisted", "Zeta CRM"),
      card("slack", "Slack"), card("gmail", "Gmail"),
    ].sort(byPopularity);
    assert.deepEqual(sorted.map((item) => item.service), ["gmail", "slack", "17track", "zz_unlisted", "aa_unlisted"]);
  });

  it("lists each service once", () => {
    assert.equal(new Set(POPULAR_SERVICES).size, POPULAR_SERVICES.length);
  });
});
