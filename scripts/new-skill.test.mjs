import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./new-skill.mjs", import.meta.url));

function run(root, ...args) {
  return spawnSync(process.execPath, [cli, "--root", root, ...args], { encoding: "utf8" });
}

function skillMarkdown(slug) {
  const title = slug.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
  return `---
name: ${slug}
description: Describe what ${slug} does and when to use it.
---

# ${title}

1. Replace these steps with the procedure for this skill.
2. Keep helper programs in scripts/ and refer to them by a path relative to this folder.
`;
}

test("scaffolds SKILL.md and an optional scripts directory", () => {
  const root = mkdtempSync(join(tmpdir(), "waka-skill-"));
  try {
    const created = run(root, "weekly-sales-report");
    assert.equal(created.status, 0, created.stderr);
    assert.equal(created.stdout, "skills/weekly-sales-report/SKILL.md\n");
    const file = join(root, "skills", "weekly-sales-report", "SKILL.md");
    assert.equal(readFileSync(file, "utf8"), skillMarkdown("weekly-sales-report"));
    assert.equal(existsSync(join(root, "skills", "weekly-sales-report", "scripts")), false);

    const withScripts = run(root, "--scripts", "with-helpers");
    assert.equal(withScripts.status, 0, withScripts.stderr);
    assert.equal(withScripts.stdout, "skills/with-helpers/SKILL.md\n");
    const scriptsDir = join(root, "skills", "with-helpers", "scripts");
    assert.equal(statSync(scriptsDir).isDirectory(), true);
    assert.deepEqual(readdirSync(scriptsDir), []);
    assert.equal(readFileSync(join(root, "skills", "with-helpers", "SKILL.md"), "utf8"), skillMarkdown("with-helpers"));

    const longest = "a".repeat(64);
    const boundary = run(root, longest);
    assert.equal(boundary.status, 0, boundary.stderr);
    assert.match(readFileSync(join(root, "skills", longest, "SKILL.md"), "utf8"), new RegExp(`^name: ${longest}$`, "m"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects invalid names and refuses to overwrite an existing skill directory", () => {
  const root = mkdtempSync(join(tmpdir(), "waka-skill-"));
  try {
    const invalid = ["Weekly", "my_skill", "my--skill", "my-", "-mine", "tool name", "a".repeat(65), "bad/name", "日报", ""];
    for (const slug of invalid) {
      const result = slug.startsWith("-") ? run(root, "--", slug) : run(root, slug);
      assert.equal(result.status, 2, slug);
      assert.equal(result.stdout, "", slug);
      assert.match(result.stderr, /kebab-case/, slug);
    }
    assert.equal(existsSync(join(root, "skills", "bad")), false);
    assert.equal(existsSync(join(root, "skills", "Weekly")), false);

    const created = run(root, "weekly-sales-report");
    assert.equal(created.status, 0, created.stderr);
    const file = join(root, "skills", "weekly-sales-report", "SKILL.md");
    const edited = readFileSync(file, "utf8") + "edited\n";
    writeFileSync(file, edited);
    const again = run(root, "weekly-sales-report", "--scripts");
    assert.equal(again.status, 1);
    assert.equal(again.stdout, "");
    assert.match(again.stderr, /skills\/weekly-sales-report already exists/);
    assert.equal(readFileSync(file, "utf8"), edited);
    assert.equal(existsSync(join(root, "skills", "weekly-sales-report", "scripts")), false);

    for (const args of [[], ["--scripts"], ["one", "two"], ["--help", "weekly-sales-report"], ["--unknown"]]) {
      const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
      assert.equal(result.status, 2, args.join(" "));
      assert.match(result.stderr, /Usage:/, args.join(" "));
    }
    const help = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /pnpm new:skill <slug>/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
