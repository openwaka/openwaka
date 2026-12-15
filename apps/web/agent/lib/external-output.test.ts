import assert from "node:assert/strict";
import { test } from "node:test";

import { externalOutput, SEARCH_INLINE_RESULT_CHARS } from "./external-output";

const output = (chars: number) => ({ text: "x".repeat(chars) });

test("results above the default inline limit are not passed to the model whole", async () => {
  const result = await externalOutput({ folder: "aisa" })(output(9_000));
  assert.equal(result.type, "json");
  assert.equal((result.value as { truncated?: boolean }).truncated, true);
});

test("a per-tool inline limit keeps larger results inline", async () => {
  const project = externalOutput({ folder: "aisa", inlineLimit: SEARCH_INLINE_RESULT_CHARS });
  const inline = await project(output(11_000));
  assert.equal(inline.type, "json");
  assert.equal((inline.value as { truncated?: boolean }).truncated, undefined);
  const saved = await project(output(SEARCH_INLINE_RESULT_CHARS + 1));
  assert.equal((saved.value as { truncated?: boolean }).truncated, true);
});
