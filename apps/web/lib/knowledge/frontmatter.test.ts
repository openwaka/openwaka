import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BODY_MAX, BODY_SECTIONS, compileManual } from "../../scripts/build-product-manual.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

test("every manual topic compiles with valid frontmatter and the five-section body", async () => {
  const manual = await compileManual(root);
  assert.equal(manual.schemaVersion, 1);
  assert.ok(manual.topics.length > 0);
  const ids = manual.topics.map((topic) => topic.id);
  assert.deepEqual(ids, [...ids].sort(), "topics are sorted by id");
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  for (const topic of manual.topics) {
    assert.ok(topic.body.length > 0, topic.id);
    assert.ok(topic.body.length <= BODY_MAX, `${topic.id} fits in one manual lookup`);
    assert.deepEqual([...topic.body.matchAll(/^## (.+)$/gm)].map((heading) => heading[1]), BODY_SECTIONS, topic.id);
    if (topic.ownerDoc !== null) {
      await readFile(join(root, topic.ownerDoc)).catch(() => assert.fail(`${topic.id}: ownerDoc ${topic.ownerDoc} does not exist`));
    }
  }
});

test("the built bundle matches the sources", async () => {
  const built = await readFile(new URL("../generated/product-manual.json", import.meta.url), "utf8").catch(() => null);
  if (built === null) return; // Written by postinstall, predev and prebuild; absent before the first install.
  assert.deepEqual(JSON.parse(built), await compileManual(root), "run node apps/web/scripts/build-product-manual.mjs");
});

async function withTopic(edit: (text: string) => string) {
  const copy = await mkdtemp(join(tmpdir(), "waka-manual-"));
  try {
    await cp(join(root, "knowledge"), join(copy, "knowledge"), { recursive: true });
    const file = join(copy, "knowledge", "manual", "memory.md");
    await writeFile(file, edit(await readFile(file, "utf8")));
    return await compileManual(copy).then(() => null, (error: Error) => error.message);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

test("compiling rejects malformed frontmatter and bodies with a message naming the file", async () => {
  const cases: [string, (text: string) => string, RegExp][] = [
    ["missing field", (text) => text.replace(/^visibility: .*\n/m, ""), /memory\.md: missing field "visibility"/],
    ["unknown field", (text) => text.replace(/^status: /m, "tags: [a]\nstatus: "), /unknown field\(s\) tags/],
    ["bad enum", (text) => text.replace(/^status: .*$/m, "status: released"), /status "released" is not one of/],
    ["id mismatch", (text) => text.replace(/^id: .*$/m, "id: memories"), /must match the file name/],
    ["bad channel", (text) => text.replace(/^coversChannels: .*$/m, "coversChannels: [web, fax]"), /unknown channel "fax"/],
    ["not a list", (text) => text.replace(/^coversTools: .*$/m, "coversTools: bash"), /"coversTools" must be a list/],
    ["missing section", (text) => text.replace(/^## Common misconceptions$/m, "## Notes"), /exactly these H2 sections/],
    ["long summary", (text) => text.replace(/^summary: .*$/m, "summary: " + "x".repeat(201)), /summary is longer than 200/],
  ];
  for (const [name, edit, message] of cases) {
    assert.match((await withTopic(edit)) ?? "compiled", message, name);
  }
});
