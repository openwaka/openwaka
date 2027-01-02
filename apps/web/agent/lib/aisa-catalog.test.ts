import assert from "node:assert/strict";
import { test } from "node:test";

import { adsOperationDetail, buildAdsCatalog } from "./ads-catalog";
import { buildSocialCatalog, socialOperationDetail } from "./social-catalog";

test("each catalog hides only its own injected field and leaves execution schemas intact", () => {
  const names = ["connectionId", "profileId"];
  const values = Array.from({ length: 41 }, (_, i) => i);
  const properties = Object.fromEntries(names.map(name => [name, { enum: values, description: "x".repeat(301) }]));
  const doc = (source: string) => ({ paths: { [`/apis/v1/${source}/items`]: { post: {
    operationId: "example", "x-aisa-capabilities": { required_scope: source + ":read" },
    parameters: names.map(name => ({ name, in: "query" })),
    requestBody: { content: { "application/json": { schema: { properties, required: names } } } },
  } } } });
  const ads = buildAdsCatalog(doc("ads")).operations[0]!;
  const social = buildSocialCatalog(doc("social")).operations[0]!;
  const original = structuredClone([ads, social]);
  for (const [detail, visible] of [[adsOperationDetail(ads), "profileId"], [socialOperationDetail(social), "connectionId"]] as const) {
    assert.deepEqual(detail.query.map(param => param.name), [visible]);
    assert.deepEqual(detail.body, { required: [visible], properties: {
      [visible]: { enum: values.slice(0, 40), description: "x".repeat(299) + "…" },
    } });
  }
  assert.deepEqual([ads, social], original);
});
