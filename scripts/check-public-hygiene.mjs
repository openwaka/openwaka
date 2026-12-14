#!/usr/bin/env node
/**
 * Optional repository hygiene check driven by an externally configured regex
 * (`HYGIENE_BLOCKLIST_REGEX`). When unset (e.g., community forks), the check
 * exits 0 so external contributors are never blocked.
 *
 * Output intentionally reports only locations (never matched tokens or patterns)
 * so CI logs cannot echo restricted strings.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";

const MAX_FILE_BYTES = 2 * 1024 * 1024;

// Public homepage headline, in each locale, that intentionally names a product. File lines may contain
// these exact phrases; anything else on the line is still checked. Branch names, PR text and commit
// messages get no exemption.
const ALLOWED_PHRASES = [
  "The Open Source Alternative to Viktor",
  "A alternativa de código aberto ao Viktor",
  "Viktor 的开源替代方案",
];

function withoutAllowedPhrases(line, phrases) {
  let rest = line;
  for (const phrase of phrases) rest = rest.split(phrase).join(" ");
  return rest;
}

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function isBinary(buf) {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function scanHygiene({ pattern, headRef = "", prTitle = "", prBody = "", commits = [], files = [], allowedPhrases = ALLOWED_PHRASES }) {
  const re = new RegExp(pattern, "i");
  const violations = [];

  if (headRef && re.test(headRef)) violations.push("branch name");
  if (prTitle && re.test(prTitle)) violations.push("PR title");
  if (prBody && re.test(prBody)) violations.push("PR description");

  for (const commit of commits) {
    if (commit.message && re.test(commit.message)) {
      violations.push(`commit ${commit.sha.slice(0, 8)}`);
    }
  }

  for (const file of files) {
    if (!file || !existsSync(file)) continue;
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
    const raw = readFileSync(file);
    if (isBinary(raw)) continue;
    const lines = raw.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (re.test(withoutAllowedPhrases(lines[i], allowedPhrases))) {
        violations.push(`${file}:${i + 1}`);
        if (violations.length >= 50) return violations;
      }
    }
  }

  return violations;
}

function main() {
  const pattern = process.env.HYGIENE_BLOCKLIST_REGEX?.trim();
  if (!pattern) {
    console.log("No repository hygiene blocklist configured; skipping.");
    return;
  }

  const eventName = process.env.EVENT_NAME ?? "";
  const baseSha = process.env.BASE_SHA?.trim() ?? "";
  const headSha = process.env.HEAD_SHA?.trim() || "HEAD";
  const isPr = eventName === "pull_request" && baseSha.length > 0;

  const commitRange = isPr ? `${baseSha}..${headSha}` : "-n1";
  const rawCommits = runGit(
    isPr
      ? ["log", "--format=%H%x1f%B%x1e", commitRange]
      : ["log", "-n", "1", "--format=%H%x1f%B%x1e", headSha],
  );
  const commits = rawCommits
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, ...rest] = entry.split("\x1f");
      return { sha: sha.trim(), message: rest.join("\x1f") };
    });

  const fileListRaw = isPr
    ? runGit(["diff", "--name-only", "--diff-filter=ACMR", "-z", `${baseSha}...${headSha}`])
    : runGit(["ls-files", "-z"]);
  const files = fileListRaw.split("\0").filter(Boolean);

  const violations = scanHygiene({
    pattern,
    headRef: process.env.HEAD_REF ?? "",
    prTitle: process.env.PR_TITLE ?? "",
    prBody: process.env.PR_BODY ?? "",
    commits,
    files,
  });

  if (violations.length > 0) {
    console.error("Repository hygiene check failed. Restricted pattern matched in:");
    for (const loc of violations) console.error(`  - ${loc}`);
    process.exit(1);
  }

  console.log(`Repository hygiene check passed (${commits.length} commit(s), ${files.length} file(s) scanned).`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
