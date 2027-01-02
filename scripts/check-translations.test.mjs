import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./check-translations.mjs", import.meta.url));
const locales = ["zh", "pt-BR", "de"];

test("a changed English article needs its translations, and parallel edits of one article merge", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "waka-translations-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
  const write = (file, text) => { mkdirSync(dirname(join(cwd, file)), { recursive: true }); writeFileSync(join(cwd, file), text); };
  const body = (first, last) => `## A\n\n${first}\n\n## B\n\nSame.\n\n## C\n\n${last}\n`;
  const english = (id, text, { visibility = "public", status = "shipped", tools = "[]" } = {}) => write(`knowledge/manual/${id}.md`, `---\nid: ${id}\ntitle: T\nsummary: S.\nvisibility: ${visibility}\nstatus: ${status}\ncoversTools: ${tools}\n---\n\n${text}`);
  const translate = (locale, id, text, extra = "") => write(`knowledge/locales/${locale}/${id}.md`, `---\nid: ${id}\ntitle: T\nsummary: S.\n${extra}---\n\n${text}`);
  const all = (id, text) => { english(id, text); for (const locale of locales) translate(locale, id, text); };
  const commit = (message) => { git("add", "-A"); git("commit", "-qm", message); };
  const check = (base) => { const run = spawnSync(process.execPath, [cli, base], { cwd, encoding: "utf8" }); return { status: run.status, files: run.stderr.match(/knowledge\/locales\/\S+/g) ?? [], stderr: run.stderr }; };
  const clean = { status: 0, files: [], stderr: "" };

  git("init", "-q", "-b", "main");
  for (const id of ["memory", "sites"]) all(id, body("one", "two"));
  english("inside", body("one", "two"), { visibility: "internal" });
  commit("base");
  const base = git("rev-parse", "HEAD");
  assert.deepEqual(check(base), clean);

  // Fields that are not translated, and internal articles, need nothing.
  english("memory", body("one", "two"), { tools: "[remember]" });
  english("inside", body("changed", "two"), { visibility: "internal" });
  assert.deepEqual(check(base), clean);

  english("memory", body("changed", "two"));
  assert.deepEqual(check(base).files, locales.map((locale) => `knowledge/locales/${locale}/memory.md`));
  assert.equal(check(base).status, 1);
  english("memory", body("changed", "two"), { status: "beta" });
  assert.equal(check(base).files.length, 3);
  translate("zh", "memory", body("changed", "two"));
  translate("de", "memory", body("changed", "two"));
  assert.deepEqual(check(base).files, ["knowledge/locales/pt-BR/memory.md"]);
  // The wording still holds in this language.
  translate("pt-BR", "memory", body("one", "two"), "checked: 2026-12-26\n");
  assert.deepEqual(check(base), clean);
  git("reset", "-q", "--hard", base);

  // Two branches edit different sections of one article. This conflicted in every translation while each stored a fingerprint.
  git("switch", "-qc", "other");
  all("memory", body("one", "theirs"));
  commit("other");
  git("switch", "-q", "main");
  all("memory", body("ours", "two"));
  commit("ours");
  git("merge", "-q", "--no-edit", "other");
  // CI compares the merge commit of a pull request with its first parent.
  assert.deepEqual(check("HEAD^1"), clean);

  const unknown = check("no-such-commit");
  assert.notEqual(unknown.status, 0);
});

// Here, because CI runs this file on every pull request, and the tests of the client cannot read its texts.
test("the native client goes by its present name in every language", () => {
  const lines = readFileSync(new URL("../apps/client/locales/app.yml", import.meta.url), "utf8").split("\n");
  // Keys, such as `apps.waka`, start their line. A text that has to say the former name needs an exception here.
  const texts = lines.filter((line) => /^ +(en|zh|pt-BR|de): /.test(line));
  assert.ok(texts.some((text) => text.includes("Setall")));
  assert.deepEqual(texts.filter((text) => /waka/i.test(text)), []);
});
