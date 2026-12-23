// Compile the Docs translations in knowledge/locales/ into one JSON bundle the public Docs (/zh/docs, /pt-br/docs) import.
// The agent's runtime manual never reads this: it answers from the English articles only.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileManual, parseFrontmatter } from "./build-product-manual.mjs";

/** The Docs languages besides English, by their locale id (lib/locale.ts), and the five H2s each translation uses. */
export const TRANSLATED_SECTIONS = {
  zh: ["功能说明", "适用范围和前提条件", "使用方法", "限制和边界", "常见误解"],
  "pt-BR": ["O que faz", "Disponibilidade e pré-requisitos", "Como usar", "Limites", "Equívocos comuns"],
  de: ["Überblick", "Verfügbarkeit und Voraussetzungen", "Verwendung", "Grenzen", "Häufige Irrtümer"],
};
/** `source` is the fingerprint of the English article the translation was made from (sourceFingerprint); without one it is out of date. */
const FIELDS = ["id", "title", "summary", "source"];
const SUMMARY_MAX = 200;

/** What a translation was made from: the first 12 hex digits of the SHA-256 of the English title, summary and body. */
export function sourceFingerprint(topic) {
  return createHash("sha256").update(`${topic.title}\n${topic.summary}\n${topic.body}`).digest("hex").slice(0, 12);
}

const translated = (topic) => topic.visibility === "public" && ["shipped", "beta"].includes(topic.status);

function validate({ meta, body }, file, name, sections) {
  const keys = Object.keys(meta);
  const wrong = keys.filter((key) => !FIELDS.includes(key));
  if (wrong.length) throw new Error(`${file}: unknown field(s) ${wrong.join(", ")}`);
  for (const key of ["id", "title", "summary"]) if (!meta[key]) throw new Error(`${file}: "${key}" must not be empty`);
  if (`${meta.id}.md` !== name) throw new Error(`${file}: id "${meta.id}" must match the file name`);
  if (meta.summary.length > SUMMARY_MAX) throw new Error(`${file}: summary is longer than ${SUMMARY_MAX} characters`);
  if (/^#\s/m.test(body)) throw new Error(`${file}: the body must not have an H1; the title comes from frontmatter`);
  const headings = [...body.matchAll(/^## (.+)$/gm)].map((heading) => heading[1].trim());
  if (headings.join("\n") !== sections.join("\n")) throw new Error(`${file}: the body must have exactly these H2 sections in order: ${sections.join(" / ")}`);
  return { id: meta.id, title: meta.title, summary: meta.summary, source: meta.source ?? null, body };
}

/**
 * Reads and validates `<root>/knowledge/locales/<locale>/<id>.md` against the compiled English manual. A malformed file, or
 * one without a public English source, is an error. Validate beta translations without publishing them. A missing translation, or one whose `source` no longer
 * matches its English article, is listed in `stale` instead (the Docs then show the English text for a missing one), so
 * editing an English article never breaks install or dev; the test suite (lib/knowledge/locales.test.ts) refuses both.
 */
export async function compileDocsLocales(root, manual) {
  const english = new Map(manual.topics.filter(translated).map((topic) => [topic.id, topic]));
  const locales = {};
  const stale = [];
  for (const [locale, sections] of Object.entries(TRANSLATED_SECTIONS)) {
    const directory = join(root, "knowledge", "locales", locale);
    const names = (await readdir(directory).catch(() => [])).filter((name) => name.endsWith(".md")).sort();
    const articles = [];
    for (const name of names) {
      const file = `knowledge/locales/${locale}/${name}`;
      const text = (await readFile(join(directory, name), "utf8")).replace(/\r\n/g, "\n");
      const article = validate(parseFrontmatter(text, file), file, name, sections);
      const source = english.get(article.id);
      if (!source) throw new Error(`${file}: "${article.id}" is not a public, shipped article or a public beta in knowledge/manual`);
      const expected = sourceFingerprint(source);
      if (article.source !== expected) stale.push({ file, reason: "changed", expected });
      if (source.status === "shipped") articles.push({ id: article.id, title: article.title, summary: article.summary, body: article.body });
    }
    for (const id of english.keys()) {
      if (!names.includes(`${id}.md`)) stale.push({ file: `knowledge/locales/${locale}/${id}.md`, reason: "missing", expected: sourceFingerprint(english.get(id)) });
    }
    locales[locale] = articles;
  }
  return { locales, stale };
}

/** A Git conflict in which both sides only changed `source`. */
const SOURCE_CONFLICT = /^<<<<<<< .*\nsource: \w+\n(?:\|{7} .*\nsource: \w+\n)?=======\nsource: \w+\n>>>>>>> .*$/m;

/**
 * After a merge in which both sides updated an article and its translations, writes the fingerprint of the merged English
 * article. A file with any other conflict, or whose English article still has one, is left alone and listed in `left`.
 */
export async function resolveSources(root) {
  const conflicted = [];
  for (const locale of Object.keys(TRANSLATED_SECTIONS)) {
    for (const name of (await readdir(join(root, "knowledge", "locales", locale))).filter((entry) => entry.endsWith(".md"))) {
      const file = `knowledge/locales/${locale}/${name}`;
      const text = await readFile(join(root, file), "utf8");
      if (/^<{7} /m.test(text)) conflicted.push({ file, name, text });
    }
  }
  const resolved = [];
  const left = [];
  for (const { file, name, text } of conflicted) {
    const english = `knowledge/manual/${name}`;
    const source = await readFile(join(root, english), "utf8");
    if (/^<{7} /m.test(source) || /^<{7} /m.test(text.replace(SOURCE_CONFLICT, ""))) {
      left.push(file);
      continue;
    }
    const { meta, body } = parseFrontmatter(source.replace(/\r\n/g, "\n"), english);
    await writeFile(join(root, file), text.replace(SOURCE_CONFLICT, `source: ${sourceFingerprint({ ...meta, body })}`));
    resolved.push(file);
  }
  return { resolved, left };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const destination = fileURLToPath(new URL("../lib/generated/docs-locales.json", import.meta.url));
  const resolving = process.argv.includes("--resolve") ? resolveSources(root) : Promise.resolve({ resolved: [], left: [] });
  resolving
    .then(({ resolved, left }) => {
      for (const file of resolved) console.log(`${file}: resolved`);
      if (left.length) throw new Error(`Resolve these conflicts by hand, then run this again:\n${left.join("\n")}`);
      return compileManual(root);
    })
    .then((manual) => compileDocsLocales(root, manual))
    .then(async (bundle) => {
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, JSON.stringify(bundle));
      for (const entry of bundle.stale) console.warn(`${entry.file}: ${entry.reason === "missing" ? "missing" : "out of date"}`);
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
