#!/usr/bin/env node
// Fail when the text of an English manual article changed since <base> and one of its translations did not.
// It compares two versions instead of storing a fingerprint in each translation, which two branches could never merge.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TRANSLATED_SECTIONS, translated } from "../apps/web/scripts/build-docs-locales.mjs";
import { parseFrontmatter } from "../apps/web/scripts/build-product-manual.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const root = git("rev-parse", "--show-toplevel").trim();
const base = process.argv[2] ?? git("merge-base", "origin/main", "HEAD").trim();
git("rev-parse", "--verify", `${base}^{commit}`);

const before = (file) => git("show", `${base}:${file}`).replace(/\r\n/g, "\n");
const now = (file) => readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n");
const changed = (filter, path) => git("-C", root, "diff", "--no-renames", "--name-only", `--diff-filter=${filter}`, "-z", base, "--", path).split("\0").filter(Boolean);

const touched = new Set(changed("AM", "knowledge/locales"));
const stale = [];
for (const file of changed("M", "knowledge/manual").filter((name) => name.endsWith(".md"))) {
  const [old, current] = [parseFrontmatter(before(file), file), parseFrontmatter(now(file), file)];
  // Only the title, summary and body are translated.
  const text = ({ meta, body }) => JSON.stringify([meta.title, meta.summary, body]);
  if (!translated(current.meta) || text(old) === text(current)) continue;
  for (const locale of Object.keys(TRANSLATED_SECTIONS)) {
    const translation = `knowledge/locales/${locale}/${file.split("/").pop()}`;
    // locales.test.ts reports a missing translation.
    if (existsSync(join(root, translation)) && !touched.has(translation)) stale.push(translation);
  }
}
if (stale.length) {
  console.error(`The English article changed but these translations did not:\n${stale.map((file) => `  ${file}`).join("\n")}\nUpdate them. If the wording still holds, set "checked: <today, YYYY-MM-DD>" in the translation's frontmatter.`);
  process.exitCode = 1;
}
