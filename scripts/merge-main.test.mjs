import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./merge-main.mjs", import.meta.url));
const env = { ...process.env, GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.org", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.org", GIT_CONFIG_GLOBAL: "/dev/null" };

/** An origin with pull request #1 (branch `first`) and a clone on `second`, which was built on #1 and went on editing the same line. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "waka-merge-main-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [origin, clone] = [join(root, "origin"), join(root, "clone")];
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const commit = (cwd, files, message) => {
    for (const [file, text] of Object.entries(files)) writeFileSync(join(cwd, file), text);
    git(cwd, "add", "-A");
    git(cwd, "commit", "-qm", message);
  };
  execFileSync("git", ["init", "-q", "-b", "main", origin], { env });
  commit(origin, { "a.txt": "start\n", "b.txt": "start\n" }, "base");
  git(origin, "switch", "-qc", "first");
  commit(origin, { "a.txt": "first\n" }, "first");
  git(origin, "update-ref", "refs/pull/1/head", "first");
  git(origin, "switch", "-qc", "second");
  commit(origin, { "a.txt": "second\n" }, "second");
  git(origin, "switch", "-q", "main");
  commit(origin, { "c.txt": "before\n" }, "Before (#7)");
  git(origin, "update-ref", "refs/pull/7/head", "main");
  const squash = (extra = {}) => {
    git(origin, "merge", "-q", "--squash", "first");
    commit(origin, extra, "First (#1)");
  };
  const checkout = () => execFileSync("git", ["clone", "-q", "-b", "second", origin, clone], { env });
  return {
    clone, checkout, squash, commit: (files, message) => commit(origin, files, message), git: (...args) => git(clone, ...args),
    run: () => spawnSync(process.execPath, [cli], { cwd: clone, env, encoding: "utf8" }), read: (file) => readFileSync(join(clone, file), "utf8"),
  };
}

test("a squash-merged pull request that this branch was built on does not conflict again", (t) => {
  const f = fixture(t);
  f.squash();
  f.commit({ "b.txt": "later\n" }, "Later");
  f.checkout();
  const start = f.git("rev-parse", "HEAD");
  assert.notEqual(spawnSync("git", ["merge", "--no-edit", "origin/main"], { cwd: f.clone, env }).status, 0, "a plain merge conflicts");
  f.git("merge", "--abort");
  assert.equal(f.git("rev-parse", "HEAD"), start);

  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /#1 is already in this branch/);
  assert.deepEqual(["a.txt", "b.txt", "c.txt"].map(f.read), ["second\n", "later\n", "before\n"]);
  assert.equal(f.git("merge-base", "HEAD", "origin/main"), f.git("rev-parse", "origin/main"));
  assert.equal(f.git("for-each-ref", "refs/merge-main"), "");
});

test("changes that main made to the same work are not dropped", (t) => {
  // The squash holds more than the pull request had when this branch was cut from it.
  const extra = fixture(t);
  extra.squash({ "b.txt": "fixed while merging\n" });
  extra.checkout();
  const kept = extra.run();
  assert.equal(kept.status, 1);
  assert.match(kept.stderr, /Merge main conflicts in:\na\.txt/);

  // A later edit of the same line is a real conflict.
  const later = fixture(t);
  later.squash();
  later.commit({ "a.txt": "changed on main\n" }, "Later");
  later.checkout();
  const real = later.run();
  assert.equal(real.status, 1);
  assert.match(real.stderr, /conflicts in:\na\.txt/);
});

test("uncommitted changes stop it", (t) => {
  const f = fixture(t);
  f.checkout();
  writeFileSync(join(f.clone, "a.txt"), "draft\n");
  const result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Commit or stash/);
  assert.equal(f.read("a.txt"), "draft\n");
});
