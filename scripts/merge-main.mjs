#!/usr/bin/env node
// Merge origin/main into the current branch: node scripts/merge-main.mjs
// Pull requests are squash-merged, so a branch built on another pull request meets the same work again on main as one new
// commit, and every file both touched can conflict. This records such a squash commit as already merged, then merges the rest.
import { spawnSync } from "node:child_process";

const run = (...args) => spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const git = (...args) => {
  const result = run(...args);
  if (result.status !== 0) throw new Error(`git ${args[0]}: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout.trim();
};
const merge = (commit, message, ...options) => {
  if (run("merge", "--no-edit", "-m", message, ...options, commit).status === 0) return;
  const files = git("diff", "--name-only", "--diff-filter=U");
  // Not a conflict, for example a hook that refused the commit.
  if (!files) throw new Error(`Could not finish "${message}". Check git status.`);
  throw new Error(`${message} conflicts in:\n${files}\nResolve them, commit, then run this again.`);
};

try {
  if (git("status", "--porcelain", "--untracked-files=no")) throw new Error("Commit or stash your changes first.");
  git("fetch", "-q", "origin", "main");
  const main = git("rev-parse", "FETCH_HEAD");
  // Oldest first. GitHub ends the subject of a squash commit with its pull request number.
  const squashes = git("log", "--reverse", "--first-parent", "--format=%H %s", `HEAD..${main}`).split("\n")
    .map((line) => /^(\w+) .*\(#(\d+)\)$/.exec(line)).filter(Boolean).map(([, commit, number]) => ({ commit, number }));
  if (squashes.length) git("fetch", "-q", "origin", ...squashes.map(({ number }) => `+refs/pull/${number}/head:refs/merge-main/${number}`));
  for (const { commit, number } of squashes) {
    const head = `refs/merge-main/${number}`;
    if (run("merge-base", "--is-ancestor", head, "HEAD").status !== 0) continue;
    // Skip it only when the squash is exactly that pull request merged into the main of its time.
    if (run("merge-tree", "--write-tree", `${commit}^`, head).stdout.trim() !== git("rev-parse", `${commit}^{tree}`)) continue;
    merge(`${commit}^`, `Merge main up to #${number}`);
    merge(commit, `Record #${number} as merged: this branch already contains it`, "-s", "ours");
    console.log(`#${number} is already in this branch`);
  }
  merge(main, "Merge main");
  console.log("Merged main");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  for (const ref of git("for-each-ref", "--format=%(refname)", "refs/merge-main").split("\n").filter(Boolean)) run("update-ref", "-d", ref);
}
