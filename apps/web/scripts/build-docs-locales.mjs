// Compile the Docs translations in knowledge/locales/ into one JSON bundle the public Docs (/zh/docs, /pt-br/docs) import.
// The agent's runtime manual never reads this: it answers from the English articles only.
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
/** `checked` is the date someone found that an edit of the English article needs no change here; scripts/check-translations.mjs asks for it.
 * `source` is an unused fingerprint: leave it alone. Removing the lines now would conflict with every open branch that changed one. */
const FIELDS = ["id", "title", "summary", "checked", "source"];
const SUMMARY_MAX = 200;

export const translated = (topic) => topic.visibility === "public" && ["shipped", "beta"].includes(topic.status);

function validate({ meta, body }, file, name, sections) {
  const keys = Object.keys(meta);
  const wrong = keys.filter((key) => !FIELDS.includes(key));
  if (wrong.length) throw new Error(`${file}: unknown field(s) ${wrong.join(", ")}`);
  for (const key of ["id", "title", "summary"]) if (!meta[key]) throw new Error(`${file}: "${key}" must not be empty`);
  if (`${meta.id}.md` !== name) throw new Error(`${file}: id "${meta.id}" must match the file name`);
  if ("checked" in meta && !/^\d{4}-\d{2}-\d{2}$/.test(meta.checked)) throw new Error(`${file}: "checked" must be a date like 2026-01-31`);
  if (meta.summary.length > SUMMARY_MAX) throw new Error(`${file}: summary is longer than ${SUMMARY_MAX} characters`);
  if (/^#\s/m.test(body)) throw new Error(`${file}: the body must not have an H1; the title comes from frontmatter`);
  const headings = [...body.matchAll(/^## (.+)$/gm)].map((heading) => heading[1].trim());
  if (headings.join("\n") !== sections.join("\n")) throw new Error(`${file}: the body must have exactly these H2 sections in order: ${sections.join(" / ")}`);
  return { id: meta.id, title: meta.title, summary: meta.summary, body };
}

/**
 * Reads and validates `<root>/knowledge/locales/<locale>/<id>.md` against the compiled English manual. A malformed file, or
 * one without a public English source, is an error. Validate beta translations without publishing them. A missing translation
 * is listed in `missing` instead and the Docs show the English text; the test suite (lib/knowledge/locales.test.ts) refuses it.
 */
export async function compileDocsLocales(root, manual) {
  const english = new Map(manual.topics.filter(translated).map((topic) => [topic.id, topic]));
  const locales = {};
  const missing = [];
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
      if (source.status === "shipped") articles.push(article);
    }
    for (const id of english.keys()) {
      if (!names.includes(`${id}.md`)) missing.push(`knowledge/locales/${locale}/${id}.md`);
    }
    locales[locale] = articles;
  }
  return { locales, missing };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const destination = fileURLToPath(new URL("../lib/generated/docs-locales.json", import.meta.url));
  compileManual(root)
    .then((manual) => compileDocsLocales(root, manual))
    .then(async (bundle) => {
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, JSON.stringify(bundle));
      for (const file of bundle.missing) console.warn(`${file}: missing`);
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
