import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";

import { CATEGORY_LABEL_KEYS } from "./connector-categories";
import { LOCALES } from "./locale";
import { listedPlugins, listedSource, reviewedUpdate, type ListedPlugin } from "./plugin-list";

const line = z.string().regex(/^\S(.*\S)?$/);
const domain = z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
const entry = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/), packageName: line, name: line, author: line, license: line,
  category: z.enum(Object.keys(CATEGORY_LABEL_KEYS)),
  summary: z.strictObject(Object.fromEntries(LOCALES.map(locale => [locale, line.max(140)]))),
  repository: z.string().regex(/^[\w-]+\/[\w.-]+$/), directory: z.string().regex(/^([\w-][\w.-]*(\/[\w-][\w.-]*)*)?$/),
  commit: z.string().regex(/^[0-9a-f]{40}$/), skills: z.array(line),
  services: z.array(z.strictObject({ name: line, domain })),
  // Only our own files. A picture from another server would tell it who opens the page.
  icon: z.string().regex(/^\/[\w-][\w./-]*$/).refine(path => existsSync(new URL("../public" + path, import.meta.url))).optional(),
}).refine(plugin => plugin.skills.length + plugin.services.length > 0);

/** What is wrong with a list, by entry and field. */
function problems(list: unknown[]) {
  const found = list.flatMap((plugin, index) => entry.safeParse(plugin).error?.issues.map(issue => index + "." + issue.path.join(".")) ?? []);
  for (const field of ["id", "packageName"] as const) {
    const values = (list as ListedPlugin[]).map(plugin => plugin[field]);
    values.forEach((value, index) => { if (values.indexOf(value) !== index) found.push(index + "." + field); });
  }
  return [...new Set(found)];
}

test("every listed plugin has a full commit, a known category and all languages", () => {
  assert.deepEqual(problems(listedPlugins), []);
});

test("the check names an entry with a short or missing commit, a repeated id, an unknown category, a missing language or a foreign icon", () => {
  const [good, other] = listedPlugins;
  const withField = (field: object) => problems([good, { ...other, ...field }]);
  assert.deepEqual(withField({}), []);
  assert.deepEqual(withField({ commit: good.commit.slice(0, 8) }), ["1.commit"]);
  assert.deepEqual(withField({ commit: undefined }), ["1.commit"]);
  assert.deepEqual(withField({ commit: "main" }), ["1.commit"]);
  assert.deepEqual(withField({ id: good.id }), ["1.id"]);
  assert.deepEqual(withField({ packageName: good.packageName }), ["1.packageName"]);
  assert.deepEqual(withField({ category: "toys" }), ["1.category"]);
  for (const locale of LOCALES) {
    assert.deepEqual(withField({ summary: { ...other.summary, [locale]: undefined } }), ["1.summary." + locale]);
    assert.deepEqual(withField({ summary: { ...other.summary, [locale]: " " } }), ["1.summary." + locale]);
  }
  for (const icon of ["https://example.org/logo.png", "//example.org/logo.png", "/no-such-file.png"]) assert.deepEqual(withField({ icon }), ["1.icon"]);
});

test("the address names the commit, and only a plugin from the list learns about another reviewed commit", () => {
  const [plugin] = listedPlugins;
  assert.equal(listedSource(plugin), "https://github.com/" + plugin.repository + "/tree/" + plugin.commit + "/" + plugin.directory);
  assert.equal(listedSource({ ...plugin, directory: "" }), "https://github.com/" + plugin.repository + "/tree/" + plugin.commit);
  const old = "0".repeat(40);
  assert.equal(reviewedUpdate({ listed: plugin.id, commit: old }), plugin);
  assert.equal(reviewedUpdate({ listed: plugin.id, commit: plugin.commit }), undefined);
  assert.equal(reviewedUpdate({ listed: "gone-from-the-list", commit: old }), undefined);
  assert.equal(reviewedUpdate({ commit: old }), undefined);
});
