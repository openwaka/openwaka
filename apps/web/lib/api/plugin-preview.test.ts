import { zipFixture } from "@waka/db/testing";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import sharp from "sharp";

import { previewPlugins } from "./plugin-preview";
import { zipUploadFiles } from "./skill-upload";
import { githubFiles, pluginBranch, pluginBranchFiles } from "./skill-github";

const version = "https://agent-plugins.org/schemas/1.1.0/";
const manifest = { $schema: version + "plugin.schema.json", name: "example.tools" };
const service = { type: "streamable-http", url: "https://service.example.org/mcp?region=private" };
const mcp = { $schema: version + "mcp.schema.json", mcpServers: { search: service } };
const skill = "---\nname: find-stuff\ndescription: Find a record.\n---\nUse the index.";
const files = (entries: Record<string, unknown>) => zipUploadFiles(zipFixture(Object.entries(entries).map(([path, data]) =>
  ({ path, data: typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data) }))));
const preview = (entries: Record<string, unknown>) => previewPlugins(files(entries));

test("only supported manifests expose usable HTTPS links to the publisher's policies", async () => {
  const privacyPolicyUrl = "https://publisher.example.org/privacy#rights";
  const termsOfServiceUrl = "https://publisher.example.org/terms";
  const policies = { privacyPolicyUrl, termsOfServiceUrl };
  for (const [path, input, expected] of [
    ["plugin.json", { ...manifest, ...policies }, policies],
    ["plugin.json", { ...manifest, ...policies, $schema: version.replace("1.1", "1.0") + "plugin.schema.json" }, {}],
    [".claude-plugin/plugin.json", { name: "alternate", ...policies }, policies],
    [".claude-plugin/plugin.json", { name: "alternate", displayName: {}, privacyPolicyUrl: 42 }, {}],
    ["plugin.json", { ...manifest, privacyPolicyUrl: "http://publisher.example.org", termsOfServiceUrl: "invalid" }, {}],
    ["plugin.json", { ...manifest, privacyPolicyUrl: "https://name@publisher.example.org", termsOfServiceUrl }, { termsOfServiceUrl }],
  ] as const) {
    const { plugins: [item] } = await preview({ [path]: input, "skills/find-stuff/SKILL.md": skill });
    assert.ok(item.ok);
    const actual = Object.fromEntries(Object.entries(item).filter(([key, value]) => key in policies && value !== undefined));
    assert.deepEqual(actual, expected);
  }
});

test("an invalid standard package never falls back to an alternate manifest or stops a sibling", async () => {
  const icon = await sharp({ create: { width: 32, height: 32, channels: 3, background: "blue" } }).png().toBuffer();
  const result = await preview({
    "a/plugin.json": { ...manifest, $schema: version + "unknown.json" },
    "a/.claude-plugin/plugin.json": { name: "alternative" },
    "a/skills/find-stuff/SKILL.md": skill,
    "b/plugin.json": { ...manifest, author: { name: "Example" }, displayName: "Tools", future: true },
    "b/assets/icon.png": icon,
    "b/skills/find-stuff/SKILL.md": skill, "b/skills/bad/SKILL.md": "broken",
    "b/skills/shared/references/intro.md": "guide", "b/skills/find-stuff/scripts/build": "never run",
    "b/mcp.json": { ...mcp, mcpServers: { search: { ...service, headers: { "X-Example": "private" } },
      local: { type: "stdio", command: "unused" }, bad: { ...service, url: "bad" } } },
    "b/.mcp.json": { mcpServers: { second: { ...service, type: "http" } } }, "b/hooks.json": {},
  });
  assert.equal(result.kind, "plugins");
  assert.equal(result.total, 2);
  const [bad, good] = result.plugins;
  assert.ok(!bad.ok && bad.error.includes("$schema"));
  assert.ok(good.ok);
  assert.equal(good.directory, "b");
  assert.equal(good.name, "example.tools");
  assert.equal(good.author, "Example");
  assert.equal(good.displayName, "Tools");
  assert.match(good.icon!, /^data:image\/png;base64,/);
  assert.deepEqual(good.ignored, ["future"]);
  assert.deepEqual(good.skills.map(s => s.name), ["find-stuff"]);
  assert.equal(good.fileCount, 9);
  assert.deepEqual(good.scripts, ["skills/find-stuff/scripts/build"]);
  assert.deepEqual(good.connections, [{ name: "search", domain: "service.example.org" }]);
  assert.deepEqual(good.skipped.map(s => s.name).sort(), ["bad", "hooks.json", "local", "skills/bad"]);
  assert.ok(!JSON.stringify(result).includes("private"));
});

test("two supported contracts use version-specific rules, and errors are local", async () => {
  for (const bad of [{ ...manifest, name: "x--y" }, { ...manifest, version: 1 }, { ...manifest, author: { role: "a" } },
    { ...manifest, extensions: { x: {} } }, { ...manifest, $schema: version + "future/plugin.schema.json" }, "{"]) {
    assert.equal((await preview({ "plugin.json": bad, "mcp.json": mcp })).plugins[0].ok, false);
  }
  const v1 = version.replace("1.1.0", "1.0.0");
  const pkg = { ...manifest, $schema: v1 + "plugin.schema.json", displayName: "ignored" };
  const [item] = (await preview({
    "plugin.json": pkg, ".claude-plugin/plugin.json": { name: "different" }, ".mcp.json": {},
    "mcp.json": { ...mcp, $schema: v1 + "mcp.schema.json" }, "assets/icon.png": "not an image",
  })).plugins;
  assert.ok(item.ok && item.connections.length === 1 && !item.icon);
  assert.deepEqual(item.ignored, ["displayName"]);
  for (const config of [mcp, "broken", { mcpServers: {} }]) {
    const [partial] = (await preview({ "plugin.json": pkg, "skills/find-stuff/SKILL.md": skill, "mcp.json": config })).plugins;
    assert.ok(partial.ok && partial.connections.length === 0 && partial.skills.length === 1);
    assert.equal(partial.skipped[0].name, "mcp.json");
  }
});

test("alternate package at depth keeps shared files, accepts inline and dotfile HTTP only once", async () => {
  const remote = { lookup: { type: "http", url: "https://example.org/api" } };
  const [pkg] = (await preview({
    "repo/vendor/sub/.claude-plugin/plugin.json": { name: "shipping", displayName: "Shipping", version: "1.0", mcpServers: remote },
    "repo/vendor/sub/.mcp.json": { mcpServers: remote },
    "repo/vendor/sub/skills/find-stuff/SKILL.md": skill, "repo/vendor/sub/skills/shared/readme.md": "reference",
    "repo/vendor/sub/hooks/hooks.json": {}, "repo/elsewhere/SKILL.md": skill,
  })).plugins;
  assert.ok(pkg.ok && pkg.directory === "repo/vendor/sub" && pkg.fileCount === 5);
  assert.equal(pkg.displayName, "Shipping");
  assert.deepEqual(pkg.connections, [{ name: "lookup", domain: "example.org" }]);
  assert.deepEqual(pkg.skipped.map(s => s.name), ["hooks/hooks.json"]);
});

test("no package distinguishes a skill from an empty source; package limits are isolated", async () => {
  assert.equal((await preview({ "wrapper/SKILL.md": skill })).kind, "skills");
  assert.equal((await preview({ "README.md": "docs" })).kind, "empty");
  const one = new Uint8Array(1024 * 1024);
  const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => ["many/" + i, ""]));
  const out = await preview({ ...many, "many/plugin.json": manifest, "size/plugin.json": manifest,
    "size/big": new Uint8Array(one.length + 1), "sum/plugin.json": manifest,
    "sum/a": one, "sum/b": one, "sum/c": one, "sum/d": one, "sum/e": one,
    "ok/plugin.json": manifest, "ok/mcp.json": mcp, "misc/big": new Uint8Array(one.length + 1) });
  assert.deepEqual(out.plugins.map(p => [p.directory, p.ok]), [["many", false], ["ok", true], ["size", false], ["sum", false]]);
});

test("public directories resolve once and file reads use the returned commit", async t => {
  const commit = "a".repeat(40);
  const repo = "https://github.com/example/collection";
  const entries = new Map([["plugin.json", JSON.stringify(manifest)], ["mcp.json", JSON.stringify(mcp)]]);
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    if (url.endsWith("/commits/main")) return new Response(commit);
    if (url.endsWith("/trees/" + commit + "%3Aone%2Ftwo?recursive=1")) {
      return Response.json({ tree: [...entries].map(([path, data]) => ({ type: "blob", mode: "100644", path,
        size: data.length, sha: createHash("sha1").update("blob " + data.length + "\0" + data).digest("hex") })) });
    }
    assert.ok(url.startsWith("https://raw.githubusercontent.com/example/collection/" + commit + "/one/two/"));
    return new Response(entries.get(url.split("/").pop()!));
  });
  const source = await githubFiles(repo + "/tree/main/one/two");
  assert.equal(source.github, repo + "/tree/" + commit + "/one/two");
  assert.equal((await previewPlugins(source.files)).plugins[0].ok, true);
  await githubFiles(source.github, source.commit);
  assert.equal(calls.filter(url => url.includes("/commits/")).length, 1);
});

test("an explicit branch wins over a short SHA prefix, other commit links stay fixed", async t => {
  const sha = "abcd" + "1".repeat(36);
  const repo = "https://github.com/example/plugins/tree/" + sha;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    if (url.endsWith("/heads/abcd111")) return Response.json({ ref: "refs/heads/abcd111", object: { type: "commit", sha } });
    return new Response(null, { status: 404 });
  });
  assert.equal(await pluginBranch(repo, sha, sha), null);
  assert.equal(await pluginBranch(repo, "abcd", sha), null);
  assert.equal(await pluginBranch(repo, "abcd111", sha), "abcd111");
  assert.equal(calls.length, 2);
});

test("qualified branch and tag links keep their meaning without overriding literal branch names", async t => {
  const commit = "1".repeat(40), repo = "https://github.com/example/store/tree/" + commit;
  const api = "https://api.github.com/repos/example/store/git/ref/";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const ref = url.slice(api.length);
    if (["heads/release/v1", "heads/heads/literal", "heads/tags/literal", "tags/v1", "tags/tags/old"].includes(ref)) {
      return Response.json({ ref: "refs/" + ref, object: { type: "commit", sha: commit } });
    }
    return new Response(null, { status: 404 });
  });
  for (const prefix of ["refs/", ""]) {
    assert.equal(await pluginBranch(repo, prefix + "heads/release/v1", commit), "release/v1");
    assert.equal(await pluginBranch(repo, prefix + "tags/v1", commit), null);
  }
  assert.equal(await pluginBranch(repo, "tags/old", commit), null);
  for (const branch of ["heads/literal", "tags/literal"]) assert.equal(await pluginBranch(repo, branch, commit), branch);
  await assert.rejects(pluginBranch(repo, "refs/heads/release/v1", "2".repeat(40)));
  await assert.rejects(pluginBranch(repo, "refs/heads/gone", commit));
  await assert.rejects(pluginBranch(repo, "refs/tags/gone", commit));
});

test("update checks resolve a moved repository by ID and keep the saved branch and directory", async t => {
  const api = "https://api.github.com", sha = "2".repeat(40);
  const repo = "https://github.com/old/store/tree/" + "1".repeat(40) + "/sample";
  const seen: string[] = [];
  let target = api + "/repositories/42/git/ref/heads/team/live";
  t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
    seen.push(url);
    if (url === api + "/repos/old/store/git/ref/heads/team/live") {
      assert.equal(opts.redirect, "manual");
      return Response.redirect(target, 301);
    }
    if (url === api + "/repositories/42") return Response.json({ full_name: "new/store" });
    if (url === api + "/repos/new/store/git/ref/heads/team/live") return Response.json({ ref: "refs/heads/team/live", object: { type: "commit", sha } });
    if (url === api + "/repos/new/store/git/trees/" + sha + "%3Asample?recursive=1") return Response.json({ tree: [] });
    throw new Error("Unexpected URL");
  });
  const result = await pluginBranchFiles(repo, "team/live");
  assert.equal(result.github, "https://github.com/new/store/tree/" + sha + "/sample");
  assert.equal(seen.length, 4);
  target = "https://example.org/repositories/42/git/ref/heads/team/live";
  await assert.rejects(pluginBranchFiles(repo, "team/live"), /Unexpected GitHub repository redirect/);
  assert.equal(seen.length, 5);
});

test("a branch check preserves path boundaries and cannot resolve a deleted branch via HEAD or tags", async t => {
  const installed = "https://github.com/example/plugins/tree/" + "1".repeat(40) + "/a%20b/sample";
  const sha = "2".repeat(40), calls: string[] = [];
  const api = "https://api.github.com/repos/example/plugins";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    if (url.endsWith("/git/ref/heads/all/stable")) return Response.json({ ref: "refs/heads/all/stable", object: { type: "commit", sha } });
    if (url.includes("/git/trees/")) return Response.json({ tree: [] });
    return new Response(null, { status: 404 });
  });
  const source = await pluginBranchFiles(installed, "all/stable");
  assert.equal(source.github, installed.replace("1".repeat(40), sha));
  await assert.rejects(pluginBranchFiles(installed, "gone"));
  for (const branch of ["", "..", "main/../other", "main//next", "next?ref=main", "HEAD", "a#b/.."]) {
    await assert.rejects(pluginBranchFiles(installed, branch));
  }
  assert.deepEqual(calls, [api + "/git/ref/heads/all/stable", api + "/git/trees/" + sha + "%3Aa%20b%2Fsample?recursive=1", api + "/git/ref/heads/gone"]);
});

test("a page can be continued, and a symbolic link cannot select the alternate manifest", async () => {
  const archive = files(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [
    ["package-" + i + "/plugin.json", manifest], ["package-" + i + "/mcp.json", mcp],
  ]).flat()));
  const page = await previewPlugins(archive);
  assert.equal(page.total, 11);
  assert.equal(page.next, 10);
  const rest = await previewPlugins(archive, page.next);
  assert.equal(rest.next, undefined);
  assert.equal(new Set([...page.plugins, ...rest.plugins].map(p => p.directory)).size, 11);
  const symlink = zipUploadFiles(zipFixture([
    { path: "plugin.json", mode: 0o120777, data: "other" },
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "alternate" }) },
    { path: "skills/find-stuff/SKILL.md", data: skill },
  ]));
  assert.equal((await previewPlugins(symlink)).plugins[0].ok, false);
});

test("unrelated manifests do not mask the alternate package, steal files or count as plugins", async () => {
  for (const unrelated of [{ name: "other" }, { $schema: "https://other.example/plugin.schema.json" }]) {
    const data = { "plugin.json": unrelated, "tools/misc/plugin.json": unrelated };
    assert.equal((await preview(data)).kind, "empty");
    const result = await preview({ ...data, ".claude-plugin/plugin.json": { name: "alt" }, "skills/find-stuff/SKILL.md": skill });
    assert.equal(result.total, 1);
    const [pkg] = result.plugins;
    assert.ok(pkg.ok && pkg.name === "alt" && pkg.fileCount === 4);
  }
});

test("alternate services accept direct and wrapped maps and disclose only the OAuth marker", async () => {
  const remote = { lookup: { type: "http", url: service.url, description: "private", note: "private", oauth: { clientId: "private" } } };
  for (const config of [remote, { mcpServers: remote }]) {
    const [pkg] = (await preview({ ".claude-plugin/plugin.json": { name: "lookup" }, ".mcp.json": config })).plugins;
    assert.ok(pkg.ok);
    assert.deepEqual(pkg.connections, [{ name: "lookup", domain: "service.example.org", oauth: true }]);
    assert.ok(!JSON.stringify(pkg).includes("private"));
  }
  const [strict] = (await preview({ "plugin.json": manifest, "mcp.json": { ...mcp,
    mcpServers: { lookup: { ...service, note: "extra" } } } })).plugins;
  assert.ok(!strict.ok && "skipped" in strict && strict.skipped[0].reason === "invalid_server");
});

test("renamed repositories use the canonical name for metadata and pinned files", async t => {
  const sha = "f".repeat(40);
  const old = "https://github.com/example/before";
  const api = "https://api.github.com";
  const contents = JSON.stringify(manifest);
  const entry = { type: "blob", mode: "100644", path: "plugin.json", size: contents.length,
    sha: createHash("sha1").update("blob " + contents.length + "\0" + contents).digest("hex") };
  let destination = api + "/repositories/123";
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    seen.push(url);
    if (url.startsWith(api + "/repos/example/before/")) {
      assert.equal(options.redirect, "manual");
      return Response.redirect(destination + url.slice((api + "/repos/example/before").length), 301);
    }
    if (url === api + "/repositories/123") return Response.json({ full_name: "example/after" });
    if (url === api + "/repos/example/after/commits/HEAD") return new Response(sha);
    if (url === api + "/repos/example/after/git/trees/" + sha + "?recursive=1") return Response.json({ tree: [entry] });
    assert.equal(url, "https://raw.githubusercontent.com/example/after/" + sha + "/plugin.json");
    return new Response(contents);
  });
  for (const pinned of [undefined, sha]) {
    const result = await githubFiles(old, pinned);
    assert.equal(result.github, "https://github.com/example/after/tree/" + sha);
    assert.equal(Buffer.from(await result.files[0].read()).toString(), contents);
  }
  destination = "https://other.example/repositories/123";
  await assert.rejects(githubFiles(old));
  assert.equal(seen.some(url => url.startsWith(destination)), false);
});

test("a dual manifest uses alternate servers only when no standard config exists", async () => {
  const base = { "plugin.json": manifest, "skills/find-stuff/SKILL.md": skill,
    ".mcp.json": { lookup: { type: "http", url: service.url, oauth: { secret: "private" } } } };
  const dual = { ...base, ".claude-plugin/plugin.json": { name: "alternate" } };
  const [fallback] = (await preview(dual)).plugins;
  assert.ok(fallback.ok);
  assert.equal(fallback.name, manifest.name);
  assert.deepEqual(fallback.connections, [{ name: "lookup", domain: "service.example.org", oauth: true }]);
  assert.ok(!JSON.stringify(fallback).includes("private"));

  const [solo] = (await preview(base)).plugins;
  assert.ok(solo.ok);
  assert.deepEqual(solo.connections, []);
  const [first] = (await preview({ ...dual, "mcp.json": mcp })).plugins;
  assert.ok(first.ok);
  assert.deepEqual(first.connections, [{ name: "search", domain: "service.example.org" }]);
  const [invalid] = (await preview({ ...dual, "mcp.json": "{" })).plugins;
  assert.ok(invalid.ok);
  assert.deepEqual(invalid.connections, []);
  assert.deepEqual(invalid.skipped.map(issue => issue.reason), ["invalid_config"]);
  const [bad] = (await preview({ ...dual, "plugin.json": { ...manifest, name: 1 } })).plugins;
  assert.equal(bad.ok, false);
});
