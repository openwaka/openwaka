import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { compileDocsLocales, TRANSLATED_SECTIONS } from "../../scripts/build-docs-locales.mjs";
import { compileManual } from "../../scripts/build-product-manual.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

test("every published article has a Chinese, Portuguese and German translation", async () => {
  const { missing } = await compileDocsLocales(root, await compileManual(root));
  assert.deepEqual(missing, []);
});

test("the built Docs translations match the sources", async () => {
  const built = await readFile(new URL("../generated/docs-locales.json", import.meta.url), "utf8").catch(() => null);
  if (built === null) return; // Written by postinstall, predev and prebuild; absent before the first install.
  assert.deepEqual(JSON.parse(built), await compileDocsLocales(root, await compileManual(root)), "run node apps/web/scripts/build-docs-locales.mjs");
});

test("a translation of an internal article fails the build", async () => {
  const copy = await mkdtemp(join(tmpdir(), "waka-locales-"));
  try {
    await cp(join(root, "knowledge"), join(copy, "knowledge"), { recursive: true });
    const sections = TRANSLATED_SECTIONS.zh.map((heading: string) => `## ${heading}\n\n文字。`).join("\n\n");
    await writeFile(join(copy, "knowledge", "locales", "zh", "unsupported-and-boundaries.md"), `---\nid: unsupported-and-boundaries\ntitle: 标题\nsummary: 摘要。\n---\n\n${sections}\n`);
    await assert.rejects(compileDocsLocales(copy, await compileManual(copy)), /not a public, shipped article/);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
});

test("the agent's runtime manual does not read the translations", async () => {
  const sources = await readdir(join(root, "apps", "web", "agent"), { recursive: true });
  for (const name of sources.filter((entry) => /\.(ts|tsx|mjs)$/.test(entry))) {
    const text = await readFile(join(root, "apps", "web", "agent", name), "utf8");
    assert.ok(!text.includes("docs-locales") && !text.includes("knowledge/locales"), name);
  }
});

test("translations name console pages and buttons as the console shows them in that language", async () => {
  const { DICTIONARY } = await import("../i18n");
  const { billingCopy } = await import("../billing-copy");
  const quoted = /「([^」\n]+)」|"([^"\n]+)"|“([^”\n]+)”/g;
  const problems: string[] = [];
  for (const locale of Object.keys(TRANSLATED_SECTIONS) as ("zh" | "pt-BR")[]) {
    // An English label is a mistake only where the console shows that label differently in this language.
    const translated = new Map<string, Set<string>>();
    const add = (english: Record<string, string>, local: Record<string, string>) => {
      for (const [key, value] of Object.entries(english)) {
        if (typeof value !== "string" || typeof local[key] !== "string" || local[key] === value) continue;
        translated.set(value, (translated.get(value) ?? new Set()).add(local[key]));
      }
    };
    add(DICTIONARY.en as Record<string, string>, DICTIONARY[locale] as Record<string, string>);
    add(billingCopy("en"), billingCopy(locale));
    const dir = join(root, "knowledge", "locales", locale);
    for (const name of (await readdir(dir)).filter((file) => file.endsWith(".md")).sort()) {
      for (const match of (await readFile(join(dir, name), "utf8")).matchAll(quoted)) {
        const label = match[1] ?? match[2] ?? match[3];
        const local = translated.get(label);
        if (local) problems.push(`knowledge/locales/${locale}/${name}: "${label}" reads ${[...local].map((text) => `"${text}"`).join(" or ")} in the ${locale} console`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("beta articles need translations, which are omitted from public Docs", async () => {
  const manual = await compileManual(root);
  const topics = manual.topics.map(topic => topic.id === "memory" ? { ...topic, status: "beta" } : topic);
  topics.push({ ...topics[0], id: "new-beta", status: "beta" });
  const { locales, missing } = await compileDocsLocales(root, { ...manual, topics });
  assert.deepEqual(missing, Object.keys(TRANSLATED_SECTIONS).map(locale => `knowledge/locales/${locale}/new-beta.md`));
  assert.doesNotMatch(JSON.stringify(locales), /"id":"memory"/);
});
