import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { compileManual, unreleasedMentions } from "../../scripts/build-product-manual.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

test("public shipped topics do not mention features that are not released", async () => {
  const found = unreleasedMentions(await compileManual(root));
  assert.deepEqual(found, [], found.map(({ file, id, term }) => `${file} mentions "${term}" (unreleased: ${id})`).join("\n"));
});

test("a mention of an unreleased term is reported with its file and term", () => {
  const topic = { id: "memory", title: "Memory", summary: "Remembers things.", visibility: "public", status: "shipped", body: "Setall will Greet The Channel soon." };
  const manual = { topics: [topic, { ...topic, id: "beta-one", status: "beta" }, { ...topic, id: "inside", visibility: "internal" }], unreleased: [{ id: "x", reason: "r", terms: ["greet the channel"] }] };
  assert.deepEqual(unreleasedMentions(manual), [{ file: "knowledge/manual/memory.md", id: "x", term: "greet the channel" }]);
});
