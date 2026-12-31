import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  countLines,
  filterSkillTree,
  formatBytes,
  HIGHLIGHT_MAX_CHARS,
  highlightLanguage,
  isMarkdownPath,
  languageLabel,
  readsLabel,
  resolveSkillFile,
  skillFolderPath,
  sortSkillPaths,
  textLines,
  whenLabel,
} from "./skills-model";

describe("skills model", () => {
  it("formats file sizes", () => {
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(2048), "2.0 KB");
    assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MB");
  });

  it("names the folder and recognises Markdown", () => {
    assert.equal(skillFolderPath("weekly-sum"), "/team/skills/weekly-sum/");
    assert.equal(isMarkdownPath("references/notes.md"), true);
    assert.equal(isMarkdownPath("README.MARKDOWN"), true);
    assert.equal(isMarkdownPath("scripts/run.py"), false);
  });

  it("lists SKILL.md first and the other files sorted, flat by relative path", () => {
    assert.deepEqual(sortSkillPaths(["scripts/run.py", "references/b.md", "SKILL.md", "references/a.md", "notes.md"]), [
      "SKILL.md",
      "notes.md",
      "references/a.md",
      "references/b.md",
      "scripts/run.py",
    ]);
  });

  it("falls back to SKILL.md for a file the skill does not have", () => {
    const paths = ["SKILL.md", "scripts/run.py"];
    assert.equal(resolveSkillFile(paths, "scripts/run.py"), "scripts/run.py");
    assert.equal(resolveSkillFile(paths, "scripts/gone.py"), "SKILL.md");
    assert.equal(resolveSkillFile(paths, null), "SKILL.md");
    assert.equal(resolveSkillFile(paths, ""), "SKILL.md");
  });

  describe("filterSkillTree", () => {
    const skills = [
      { name: "weekly-sum", description: "Sum this week's sales", paths: ["scripts/run.py", "SKILL.md", "references/pricing.md"] },
      { name: "plain-language", description: "Rewrite text so it is easy to read", paths: ["SKILL.md"] },
    ];

    it("lists every skill with all its files, SKILL.md first, when there is no search", () => {
      assert.deepEqual(filterSkillTree(skills, "  "), [
        { name: "weekly-sum", title: "weekly-sum", description: "Sum this week's sales", paths: ["SKILL.md", "references/pricing.md", "scripts/run.py"], searching: false },
        { name: "plain-language", title: "plain-language", description: "Rewrite text so it is easy to read", paths: ["SKILL.md"], searching: false },
      ]);
    });

    it("matches name and description case-insensitively and then keeps all the files", () => {
      assert.deepEqual(filterSkillTree(skills, "WEEKLY").map((entry) => [entry.name, entry.paths.length]), [["weekly-sum", 3]]);
      assert.deepEqual(filterSkillTree(skills, "easy to read").map((entry) => entry.name), ["plain-language"]);
      assert.deepEqual(filterSkillTree([{ ...skills[0]!, title: "Wochenumsatz" }], "wochen").map((entry) => [entry.name, entry.title]), [["weekly-sum", "Wochenumsatz"]]);
    });

    it("matches a file path and then lists only the matching files", () => {
      assert.deepEqual(filterSkillTree(skills, "pricing"), [
        { name: "weekly-sum", title: "weekly-sum", description: "Sum this week's sales", paths: ["references/pricing.md"], searching: true },
      ]);
      assert.deepEqual(filterSkillTree(skills, "scripts/"), [
        { name: "weekly-sum", title: "weekly-sum", description: "Sum this week's sales", paths: ["scripts/run.py"], searching: true },
      ]);
    });

    it("finds nothing for a text nothing contains", () => {
      assert.deepEqual(filterSkillTree(skills, "zzz"), []);
      assert.deepEqual(filterSkillTree([], "x"), []);
    });
  });

  it("counts lines: a final newline starts no line, an empty text has none", () => {
    assert.equal(countLines(""), 0);
    assert.equal(countLines("a"), 1);
    assert.equal(countLines("a\n"), 1);
    assert.equal(countLines("a\nb"), 2);
    assert.equal(countLines("a\nb\n"), 2);
    assert.equal(countLines("\n"), 1);
  });

  it("names the language by extension, then by the #! line, else null", () => {
    assert.equal(languageLabel("scripts/summarize.py", ""), "Python");
    assert.equal(languageLabel("lib/run.MJS", ""), "JavaScript");
    assert.equal(languageLabel("config.yml", ""), "YAML");
    assert.equal(languageLabel("references/notes.md", ""), "Markdown");
    assert.equal(languageLabel("scripts/weekly-sum", "#!/usr/bin/env python3\nprint(1)\n"), "Python");
    assert.equal(languageLabel("scripts/run", "#!/usr/bin/python\n"), "Python");
    assert.equal(languageLabel("scripts/run", "#!/bin/bash\necho hi"), "Shell");
    assert.equal(languageLabel("scripts/run", "#!/usr/bin/env -S node --flag\n"), "JavaScript");
    assert.equal(languageLabel("scripts/run", "#!/usr/bin/env perl\n"), null);
    assert.equal(languageLabel("notes.txt", "hello"), null);
    assert.equal(languageLabel("LICENSE", "text"), null);
    assert.equal(languageLabel(".env", "A=1"), null);
  });

  it("picks the prism language by extension, then by the #! line, else plain text", () => {
    const cases: Array<[string, string]> = [
      ["scripts/run.py", "python"],
      ["a.js", "javascript"],
      ["a.mjs", "javascript"],
      ["a.cjs", "javascript"],
      ["a.ts", "typescript"],
      ["ui/a.tsx", "tsx"],
      ["ui/a.jsx", "jsx"],
      ["data/a.json", "json"],
      ["a.yaml", "yaml"],
      ["a.YML", "yaml"],
      ["styles/a.css", "css"],
      ["scripts/run.sh", "text"],
      ["a.toml", "text"],
      ["data.csv", "text"],
      ["LICENSE", "text"],
    ];
    for (const [path, language] of cases) assert.equal(highlightLanguage(path, "x = 1\n"), language, path);
    assert.equal(highlightLanguage("scripts/run", "#!/usr/bin/env python3\nprint(1)\n"), "python");
    assert.equal(highlightLanguage("scripts/run", "#!/usr/bin/env node\n"), "javascript");
    assert.equal(highlightLanguage("scripts/run", "#!/bin/bash\nls\n"), "text");
    assert.equal(highlightLanguage("scripts/run", "echo hi\n"), "text");
    assert.equal(highlightLanguage("big.py", "x".repeat(HIGHLIGHT_MAX_CHARS + 1)), "text", "a file over the limit is not highlighted");
  });

  it("splits a text into numbered lines: a final newline adds none, an empty text has none", () => {
    assert.deepEqual(textLines(""), []);
    assert.deepEqual(textLines("a"), ["a"]);
    assert.deepEqual(textLines("a\nb\n"), ["a", "b"]);
    assert.deepEqual(textLines("a\n\nb"), ["a", "", "b"]);
    assert.equal(textLines("a\nb\n").length, countLines("a\nb\n"));
  });

  describe("read labels", () => {
    const now = new Date("2026-11-17T12:00:00Z");

    it("says when: today, yesterday, a date, and a date with the year", () => {
      assert.equal(whenLabel("2026-11-17T09:42:00Z", "zh", now, "UTC"), "今天 09:42");
      assert.equal(whenLabel("2026-11-16T16:08:00Z", "zh", now, "UTC"), "昨天 16:08");
      assert.equal(whenLabel("2026-11-15T10:00:00Z", "zh", now, "UTC"), "11 月 15 日");
      assert.equal(whenLabel("2025-03-09T10:00:00Z", "zh", now, "UTC"), "2025 年 3 月 9 日");
      assert.equal(whenLabel("2026-11-17T09:42:00Z", "en", now, "UTC"), "Today 09:42");
      assert.equal(whenLabel("2026-11-16T16:08:00Z", "en", now, "UTC"), "Yesterday 16:08");
      assert.equal(whenLabel("2026-11-15T10:00:00Z", "en", now, "UTC"), "Nov 15");
      assert.equal(whenLabel("2025-03-09T10:00:00Z", "en", now, "UTC"), "Mar 9, 2025");
      assert.equal(whenLabel("not a date", "en", now), null);
    });

    it("uses the given time zone for the day", () => {
      // 23:30 UTC on the 16th is already the 17th in Shanghai.
      assert.equal(whenLabel("2026-11-16T23:30:00Z", "zh", now, "Asia/Shanghai"), "今天 07:30");
    });

    it("never, or the count and the last time", () => {
      assert.equal(readsLabel({ count: 0, lastReadAt: null }, "zh", now), "从未");
      assert.equal(readsLabel({ count: 0, lastReadAt: null }, "en", now), "Never");
      assert.equal(readsLabel({ count: 12, lastReadAt: "2026-11-17T09:42:00Z" }, "zh", now, "UTC"), "12 次 · 今天 09:42");
      assert.equal(readsLabel({ count: 12, lastReadAt: "2026-11-17T09:42:00Z" }, "en", now, "UTC"), "12 times · Today 09:42");
      assert.equal(readsLabel({ count: 1, lastReadAt: "2026-11-16T09:42:00Z" }, "en", now, "UTC"), "1 time · Yesterday 09:42");
      assert.equal(readsLabel({ count: 3, lastReadAt: null }, "en", now), "3 times");
    });
  });
});
