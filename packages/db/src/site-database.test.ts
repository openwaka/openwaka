import assert from "node:assert/strict";
import { test } from "node:test";
import { siteDataRow } from "./site-data-json";

test("Site rows normalize nested driver values and retain shared objects", () => {
  const shared = Object.assign(Object.create(null), { id: 9007199254740993n, omitted: undefined });
  const cycle: unknown[] = [];
  cycle.push(cycle);
  const row = siteDataRow({
    invalid: new Date(NaN),
    bytes: [Buffer.from([0, 255]), new Uint8Array([1, 2, 3]).subarray(1, 2)],
    interval: { toPostgres: () => "3 hours", toJSON: () => "ignored" },
    nested: { toJSON: () => [shared, shared, cycle, undefined, Symbol(), () => 1] },
    ["__proto__"]: { value: 42 },
  });
  assert.deepEqual(row, {
    invalid: null, bytes: ["\\x00ff", "\\x02"], interval: "3 hours",
    nested: [{ id: "9007199254740993" }, { id: "9007199254740993" }, [null], null, null, null],
    ["__proto__"]: { value: 42 },
  });
});
