import assert from "node:assert/strict";
import { test } from "node:test";

import { excerptOf } from "./job-search";

test("what a search shows of a message begins and ends with whole words", () => {
  assert.equal(excerptOf("Blanket prices", "blanket"), "Blanket prices");
  assert.equal(excerptOf("I read all of your correspondence? Orders from Fernhill arrived today.", "Fernhill"), "…Orders from Fernhill arrived today.");
  assert.equal(excerptOf("They all answered. Orders for all our blankets are in.", "blankets"), "…Orders for all our blankets are in.");
  const long = excerptOf(`The blanket ${"is made of the softest merino wool ".repeat(8)}`, "blanket");
  assert.match(long, /^The blanket .*(?:is|made|of|the|softest|merino|wool)…$/);
  assert.ok(long.length <= 125);
});

test("a match inside a word, and languages without spaces", () => {
  assert.equal(excerptOf(`https://example.com/${"a".repeat(60)}blanket`, "blanket").endsWith("blanket"), true);
  assert.equal(excerptOf("我已经看过你上周收到的全部邮件，也核对了每一张发票，秋季毛毯的报价在下面。", "毛毯"), "…过你上周收到的全部邮件，也核对了每一张发票，秋季毛毯的报价在下面。");
  assert.equal(excerptOf("🧶".repeat(30) + " blanket", "blanket").isWellFormed(), true);
});
