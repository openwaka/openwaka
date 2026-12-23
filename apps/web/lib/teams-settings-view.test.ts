import assert from "node:assert/strict";
import { test } from "node:test";

import { parseEmails } from "./teams-settings-view";

test("pasted email lists are accepted whole or not at all", () => {
  assert.deepEqual(parseEmails(" Ana@Example.test, <bo@example.test>;\ncy@example.test\tana@example.test，"),
    ["ana@example.test", "bo@example.test", "cy@example.test"]);
  assert.equal(parseEmails("ana@example.test, Bo Li"), null);
  assert.equal(parseEmails(" , "), null);
  assert.equal(parseEmails(Array.from({ length: 501 }, (_, i) => `p${i}@example.test`).join(" ")), null);
});
