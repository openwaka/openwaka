import { MemoryObjectStore, zipFixture } from "@waka/db/testing";
import assert from "node:assert/strict";
import { test } from "node:test";

import { selectPlugin } from "./plugin-preview";
import { changePlugin, installedPlugins, installPlugin, packageKey, rememberPluginBranch, replacePlugin } from "./plugin-store";
import { zipUploadFiles } from "./skill-upload";

async function sample(name: string) {
  const files = zipUploadFiles(zipFixture([
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name }) },
    { path: "skills/count/SKILL.md", data: "---\nname: count\ndescription: Count items.\n---\nUse the reference." },
  ]));
  const selected = await selectPlugin(files, "");
  assert.ok(selected);
  return selected;
}

test("only one admin can select a legacy branch, and stale choices cannot affect replacements", async () => {
  const objects = new MemoryObjectStore(), chosen = await sample("inventory");
  const commit = "8".repeat(40);
  const origin = { github: "https://github.com/example/catalog/tree/" + commit, commit };
  const install = () => installPlugin(objects, "shop", chosen, origin, "a".repeat(64));
  assert.ok((await install()).ok);
  const [item] = await installedPlugins(objects, "shop");
  await changePlugin(objects, "shop", item.id, false);
  const outcomes = await Promise.all(["main", "release/stable"].map(name => rememberPluginBranch(objects, "shop", item.id, name)));
  assert.equal(outcomes.filter(Boolean).length, 1);
  const [saved] = await installedPlugins(objects, "shop");
  assert.ok(saved.toggleId);
  assert.deepEqual(saved, { ...item, toggleId: saved.toggleId, branch: outcomes[0] ? "main" : "release/stable", enabled: false });
  await changePlugin(objects, "shop", item.id, null);
  assert.ok((await install()).ok);
  assert.equal(await rememberPluginBranch(objects, "shop", item.id, "other"), false);
  assert.equal((await installedPlugins(objects, "shop"))[0].branch, undefined);
});

test("a stale publication leaves only the winning package, and a different team has its own index", async () => {
  const objects = new MemoryObjectStore();
  const chosen = await sample("inventory");
  const install = (team: string) => installPlugin(objects, team, chosen, {}, "a".repeat(64));
  const results = await Promise.all([install("shop"), install("shop")]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal((await Array.fromAsync(objects.list("shop/meta/plugins/"))).length, 1);
  const [item] = await installedPlugins(objects, "shop");
  assert.equal((await install("other")).ok, true);
  assert.equal((await changePlugin(objects, "other", item.id, null)).ok, false);
  assert.equal((await installedPlugins(objects, "shop"))[0].id, item.id);
});

test("team limits include disabled packages, with separate limits for file count and bytes", async () => {
  for (const field of ["bytes", "fileCount"] as const) {
    const objects = new MemoryObjectStore();
    const bound = field === "bytes" ? 10 * 1024 * 1024 : 300;
    const chosen = await sample("inventory");
    const install = async (name: string, n: number) => installPlugin(objects, "shop", {
      ...chosen, plugin: { ...chosen.plugin, name, [field]: n },
    }, {}, "b".repeat(64));
    for (const name of ["one", "two", "three"]) {
      const result = await install(name, name === "three" ? bound - 2 * Math.floor(bound / 3) : Math.floor(bound / 3));
      assert.ok(result.ok);
      assert.equal((await changePlugin(objects, "shop", result.plugin.id, false)).ok, true);
    }
    assert.deepEqual(await install("four", 1), { ok: false, status: 413, error: "team_limit" });
    assert.equal((await Array.fromAsync(objects.list("shop/meta/plugins/"))).length, 3);
  }
});

test("an interrupted uninstall can be retried without ever enabling a partially removed package", async t => {
  const objects = new MemoryObjectStore();
  const saved = await installPlugin(objects, "shop", await sample("inventory"), {}, "c".repeat(64));
  assert.ok(saved.ok);
  const { id } = saved.plugin;
  t.mock.method(objects, "delete", async () => { throw new Error("storage unavailable"); }, { times: 1 });
  await assert.rejects(changePlugin(objects, "shop", id, null), /storage unavailable/);
  assert.equal((await installedPlugins(objects, "shop"))[0].enabled, false);
  assert.equal((await changePlugin(objects, "shop", id, true)).ok, false);
  assert.equal((await changePlugin(objects, "shop", id, null)).ok, true);
  assert.deepEqual(await installedPlugins(objects, "shop"), []);
  assert.equal((await Array.fromAsync(objects.list("shop/meta/plugins/"))).length, 0);
});

for (const response of ["precondition_failed", "timeout"] as const) {
  test("a committed install keeps its archive after a lost response and " + response, async t => {
    const objects = new MemoryObjectStore();
    const put = objects.put.bind(objects);
    t.mock.method(objects, "put", async (...args: Parameters<typeof put>) => {
      const result = await put(...args);
      if (args[0] !== "shop/meta/plugins.json") return result;
      assert.equal(result.status, "written");
      if (response === "timeout") throw new Error("response lost");
      return { status: "precondition_failed" };
    });
    const saved = await installPlugin(objects, "shop", await sample("stock"), {}, "d".repeat(64));
    assert.ok(saved.ok);
    assert.deepEqual((await installedPlugins(objects, "shop")).map(p => p.id), [saved.plugin.id]);
    const key = "shop/meta/plugins/stock/" + saved.plugin.fingerprint + "/" + saved.plugin.id + ".zip";
    assert.ok(await objects.get(key));
  });
}

test("updates rotate immutable packages, preserve disabled state and remove old revisions on uninstall", async t => {
  const objects = new MemoryObjectStore(), selected = await sample("stock");
  const install = await installPlugin(objects, "org", selected, {}, "a".repeat(64));
  assert.ok(install.ok);
  const id = install.plugin.id;
  await changePlugin(objects, "org", id, false);
  const [first] = await installedPlugins(objects, "org");
  const update = async (item: typeof first, digest: string) => replacePlugin(objects, "org", item, selected, {}, digest);
  assert.equal((await update(install.plugin, "b")).ok, false);
  const outcomes = await Promise.all([update(first, "b"), update(first, "b")]);
  assert.equal(outcomes.filter(r => r.ok).length, 1);
  const [second] = await installedPlugins(objects, "org");
  const key = (item: typeof first) => packageKey("org", item);
  const count = async () => (await Array.fromAsync(objects.list("org/meta/plugins/"))).length;
  assert.equal(await count(), 2);
  assert.ok(await objects.get(key(first)));
  assert.ok(await objects.get(key(second)));
  assert.equal(second.enabled, false);
  assert.equal(second.id, first.id);
  assert.equal(second.installedAt, first.installedAt);
  assert.equal((await update(first, "c")).ok, false);
  const third = await update(second, first.fingerprint);
  assert.ok(third.ok);
  assert.notEqual(key(third.plugin), key(first));
  assert.equal(await objects.get(key(first)), null);
  assert.ok(await objects.get(key(second)));
  assert.equal(await count(), 2);
  const remove = objects.delete.bind(objects);
  t.mock.method(objects, "delete", async (path: string) => {
    if (path === key(second)) throw new Error("retry");
    return remove(path);
  }, { times: 2 });
  assert.ok((await update(third.plugin, "c")).ok);
  assert.equal(await count(), 3);
  assert.ok((await changePlugin(objects, "org", id, null)).ok);
  assert.equal(await count(), 0);
  assert.equal((await update(third.plugin, "d")).ok, false);
});

test("a replacement counts only the new files, keeps the active bytes on conflict and tolerates lost responses", async t => {
  const objects = new MemoryObjectStore(), packageA = await sample("stock");
  const full = { ...packageA, plugin: { ...packageA.plugin, bytes: 10 * 1024 * 1024, fileCount: 300 } };
  const saved = await installPlugin(objects, "org", full, {}, "d".repeat(64));
  assert.ok(saved.ok);
  const update = (selected = full) => replacePlugin(objects, "org", saved.plugin, selected, {}, "e");
  for (const prop of ["fileCount", "bytes"] as const) {
    assert.deepEqual(await update({ ...full, plugin: { ...full.plugin, [prop]: full.plugin[prop] + 1 } }),
      { ok: false, status: 413, error: "team_limit" });
  }
  const put = objects.put.bind(objects);
  let mode = "reject";
  t.mock.method(objects, "put", async (...args: Parameters<typeof put>) => {
    if (args[0] !== "org/meta/plugins.json") return put(...args);
    if (mode === "reject") return { status: "precondition_failed" };
    if (mode === "lost") await put(...args);
    throw new Error("timeout");
  });
  assert.deepEqual(await update(), { ok: false, status: 409, error: "conflict" });
  mode = "error";
  await assert.rejects(update(), /timeout/);
  assert.equal((await Array.fromAsync(objects.list("org/meta/plugins/"))).length, 1);
  assert.ok(await objects.get(packageKey("org", saved.plugin)));
  mode = "lost";
  const replacement = await update();
  assert.ok(replacement.ok);
  assert.ok(await objects.get(packageKey("org", replacement.plugin)));
  assert.equal((await installedPlugins(objects, "org"))[0].fingerprint, replacement.plugin.fingerprint);
});
