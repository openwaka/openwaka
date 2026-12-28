import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_WORKSPACE_MODEL_ID } from "../apps/web/lib/default-model.ts";
import { checkEvalModels, evalModel } from "./eval-model.mjs";

test("the live evals test WAKA_MODEL, and the product default without one", context => {
  const folder = mkdtempSync(join(tmpdir(), "waka-eval-model-"));
  context.after(() => rmSync(folder, { recursive: true }));
  const file = join(folder, ".env");
  assert.equal(evalModel({}, file), DEFAULT_WORKSPACE_MODEL_ID);
  assert.equal(evalModel({ WAKA_MODEL: " " }, file), DEFAULT_WORKSPACE_MODEL_ID);
  writeFileSync(file, 'WAKA_MODEL="test/file"\n');
  assert.equal(evalModel({}, file), "test/file");
  assert.equal(evalModel({ WAKA_MODEL: "test/shell" }, file), "test/shell");
});

test("a model that cannot run the live evals is refused", async context => {
  const good = { type: "language", tags: ["tool-use"], context_window: 200_000 };
  const data = [
    { ...good, id: "test/good" }, { ...good, id: "test/judge" }, { ...good, id: "test/image", type: "image" },
    { ...good, id: "test/no-tools", tags: [] }, { ...good, id: "test/untagged", tags: undefined }, { ...good, id: "test/small", context_window: 199_999 },
  ];
  const fetched = context.mock.method(globalThis, "fetch", async () => Response.json({ data }));
  await checkEvalModels("test/good", "test/judge");
  await assert.rejects(checkEvalModels("test/typo"), /no model test\/typo/);
  await assert.rejects(checkEvalModels("test/good", "test/retired-judge"), /no model test\/retired-judge/);
  for (const id of ["test/image", "test/no-tools", "test/untagged", "test/small"])
    await assert.rejects(checkEvalModels(id), new RegExp(id + " cannot run"));
  fetched.mock.mockImplementation(async () => new Response("", { status: 503 }));
  await assert.rejects(checkEvalModels("test/good"), /HTTP 503/);
});
