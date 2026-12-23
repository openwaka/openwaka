import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { compileDocsLocales, resolveSources, sourceFingerprint, TRANSLATED_SECTIONS } from "../../scripts/build-docs-locales.mjs";
import { compileManual } from "../../scripts/build-product-manual.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

test("every published article has an up-to-date Chinese, Portuguese and German translation", async () => {
  const { stale } = await compileDocsLocales(root, await compileManual(root));
  const report = stale.map((entry: { file: string; reason: string; expected: string }) =>
    entry.reason === "missing" ? `${entry.file}: missing` : `${entry.file}: its English article changed; update the translation, then set source: ${entry.expected}`,
  );
  assert.deepEqual(report, []);
});

test("the built Docs translations match the sources", async () => {
  const built = await readFile(new URL("../generated/docs-locales.json", import.meta.url), "utf8").catch(() => null);
  if (built === null) return; // Written by postinstall, predev and prebuild; absent before the first install.
  assert.deepEqual(JSON.parse(built), await compileDocsLocales(root, await compileManual(root)), "run node apps/web/scripts/build-docs-locales.mjs");
});

test("editing an English article marks its translations out of date, and only those", async () => {
  const copy = await mkdtemp(join(tmpdir(), "waka-locales-"));
  try {
    await cp(join(root, "knowledge"), join(copy, "knowledge"), { recursive: true });
    const file = join(copy, "knowledge", "manual", "memory.md");
    await writeFile(file, (await readFile(file, "utf8")).replace("## What it does\n\n", "## What it does\n\nA new sentence.\n\n"));
    const manual = await compileManual(copy);
    const { stale } = await compileDocsLocales(copy, manual);
    const before = (await compileDocsLocales(root, await compileManual(root))).stale.map((entry: { file: string }) => entry.file);
    const memory = manual.topics.find((topic: { id: string }) => topic.id === "memory");
    const isMemory = (entry: { file: string }) => entry.file.endsWith("/memory.md");
    assert.deepEqual(
      stale.filter(isMemory),
      Object.keys(TRANSLATED_SECTIONS).map((locale) => ({ file: `knowledge/locales/${locale}/memory.md`, reason: "changed", expected: sourceFingerprint(memory) })),
    );
    assert.deepEqual(
      stale.filter((entry: { file: string }) => !isMemory(entry)).map((entry: { file: string }) => entry.file),
      before.filter((file: string) => !file.endsWith("/memory.md")),
    );
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
});

<<<<<<< HEAD
test("a merge that conflicts only in source is resolved, and any other conflict is left alone", async () => {
  const copy = await mkdtemp(join(tmpdir(), "waka-locales-"));
  try {
    await cp(join(root, "knowledge"), join(copy, "knowledge"), { recursive: true });
    const locale = (name: string) => join(copy, "knowledge", "locales", name);
    const conflict = (text: string, line: RegExp) => text.replace(line, (ours) => `<<<<<<< HEAD\n${ours}\n=======\nsource: 0123456789ab\n>>>>>>> origin/main`);
    const edit = async (file: string, change: (text: string) => string) => writeFile(file, change(await readFile(file, "utf8")));

    const merged = await readFile(locale("zh/memory.md"), "utf8");
    await edit(locale("zh/memory.md"), (text) => conflict(text, /^source: \w+$/m));
    await edit(locale("de/memory.md"), (text) => conflict(conflict(text, /^source: \w+$/m), /^## Grenzen$/m));
    // The English article itself is not merged yet.
    await edit(join(copy, "knowledge", "manual", "sites.md"), (text) => conflict(text, /^## What it does$/m));
    await edit(locale("zh/sites.md"), (text) => conflict(text, /^source: \w+$/m));
    const untouched = await Promise.all(["de/memory.md", "zh/sites.md"].map((name) => readFile(locale(name), "utf8")));

    assert.deepEqual(await resolveSources(copy), {
      resolved: ["knowledge/locales/zh/memory.md"], left: ["knowledge/locales/zh/sites.md", "knowledge/locales/de/memory.md"],
    });
    assert.equal(await readFile(locale("zh/memory.md"), "utf8"), merged);
    assert.deepEqual(await Promise.all(["de/memory.md", "zh/sites.md"].map((name) => readFile(locale(name), "utf8"))), untouched);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
});

test("a translation of an article that is not published fails the build", async () => {
=======
test("a translation of an internal article fails the build", async () => {
>>>>>>> origin/main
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

test("beta translations are checked for freshness and omitted from public Docs", async () => {
  const manual = await compileManual(root);
  const topics = manual.topics.map(topic => topic.id === "memory" ? { ...topic, status: "beta", title: "Updated" } : topic);
  const { locales, stale } = await compileDocsLocales(root, { ...manual, topics });
  assert.equal(stale.filter(entry => entry.file.endsWith("/memory.md")).length, 3);
  assert.doesNotMatch(JSON.stringify(locales), /"id":"memory"/);
});
