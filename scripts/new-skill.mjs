#!/usr/bin/env node
// Scaffold a repository skill: skills/<slug>/SKILL.md, and optionally skills/<slug>/scripts/.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const usage = "Usage: pnpm new:skill <slug> [--scripts] [--root <dir>] | --help";
// Same rule as isSkillName in packages/db/src/skill-file.ts. A generated folder must pass that check.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MAX = 64;

function repositoryRoot() {
  return fileURLToPath(new URL("..", import.meta.url));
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

function parse(argv) {
  let scripts = false;
  let root;
  let help = false;
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--scripts") {
      scripts = true;
      continue;
    }
    if (arg === "--root") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) return { error: usage };
      root = value;
      i++;
      continue;
    }
    if (arg.startsWith("-")) return { error: usage };
    positionals.push(arg);
  }
  if (help) {
    if (positionals.length || scripts || root !== undefined) return { error: usage };
    return { help: true };
  }
  if (positionals.length !== 1) return { error: usage };
  return { slug: positionals[0], scripts, root };
}

function createSkill(slug, root, scripts) {
  if (slug.length > SLUG_MAX || !SLUG.test(slug)) {
    const error = new Error(
      `Skill slug "${slug}" must be kebab-case: 1-${SLUG_MAX} lowercase letters, digits, and single hyphens, not starting or ending with a hyphen.`,
    );
    error.exitCode = 2;
    throw error;
  }
  const skillDir = join(root, "skills", slug);
  mkdirSync(join(root, "skills"), { recursive: true });
  try {
    mkdirSync(skillDir);
  } catch (error) {
    if (error.code === "EEXIST") {
      const exists = new Error(`skills/${slug} already exists; refusing to overwrite it.`);
      exists.exitCode = 1;
      throw exists;
    }
    throw error;
  }
  writeFileSync(join(skillDir, "SKILL.md"), skillMarkdown(slug), { flag: "wx" });
  if (scripts) mkdirSync(join(skillDir, "scripts"));
}

const parsed = parse(process.argv.slice(2));
if (parsed.error) {
  console.error(parsed.error);
  process.exitCode = 2;
} else if (parsed.help) {
  console.log(usage);
  console.log("Create skills/<slug>/SKILL.md with name and description frontmatter. The slug is kebab-case.");
  console.log("An existing skill directory is left unchanged. --scripts also creates skills/<slug>/scripts/.");
  console.log("--root defaults to this repository.");
} else {
  try {
    createSkill(parsed.slug, parsed.root ?? repositoryRoot(), parsed.scripts);
    console.log(`skills/${parsed.slug}/SKILL.md`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.exitCode ?? 1;
  }
}
