import assert from "node:assert/strict";
import { test } from "node:test";

import { externalOutput, SEARCH_INLINE_RESULT_CHARS, summarizeResult } from "./external-output";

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

test("dataPath leads to what the summary describes in the saved file", () => {
  const rows = [{ id: 1, name: "a" }, { id: 2, name: "b" }];
  for (const [data, path, described] of [
    [rows, ".result", rows],
    [{ items: rows, nextPage: null }, ".result.items", rows],
    [{ data: { results: rows }, cursor: "x" }, ".result.data.results", rows],
    [{ "ad-groups": rows }, '.result["ad-groups"]', rows],
    [{ files: rows, nextPageToken: null }, ".result", { files: rows, nextPageToken: null }],
  ] as const) {
    const summary = summarizeResult(data, ".result") as { dataPath: string; samples: unknown[] };
    assert.equal(summary.dataPath, path);
    assert.deepEqual(new Function("saved", "return saved" + path)({ result: data }), described);
    assert.deepEqual(summary.samples, Array.isArray(described) ? described : [described]);
  }
  assert.deepEqual([rows, { items: rows }, { "ad-groups": rows }, { name: "a", tags: [] }].map((data) => (summarizeResult(data) as { dataPath: string }).dataPath),
    [".", ".items", '.["ad-groups"]', "."]);
  assert.equal("dataPath" in summarizeResult("plain text"), false);
});
