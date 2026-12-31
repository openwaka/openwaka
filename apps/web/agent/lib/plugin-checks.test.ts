import { db, tables } from "@waka/db";
import { zipFixture } from "@waka/db/testing";
import { inArray, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { pluginCheckSummaries, registerPluginChecks, savePluginCheck } from "../../lib/api/plugin-checks";
import { selectPlugin } from "../../lib/api/plugin-preview";
import { changePlugin, installedPlugins, installPlugin, replacePlugin, type Installed } from "../../lib/api/plugin-store";
import { GitHubCheckBatch, GitHubRateLimit, pluginBranchTip } from "../../lib/api/skill-github";
import { zipUploadFiles } from "../../lib/api/skill-upload";
import { runPluginChecks } from "./plugin-checks";

const teams = [randomUUID(), randomUUID()];
const [first, second] = teams;
const base = "a".repeat(40), next = "b".repeat(40);
const origin = { github: "https://github.com/example/shop/tree/" + base, commit: base, branch: "team/main" };
const files = (version: string) => [
  { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "inventory", version }) },
  { path: "skills/count/SKILL.md", data: "---\nname: count\ndescription: Count items.\n---\nCount stock." },
];

let dir: string;
const original = { ...process.env };
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "plugin-checks-"));
  delete process.env.WAKA_S3_BUCKET_NAME;
  delete process.env.S3_BUCKET_NAME;
  process.env.WAKA_LOCAL_BLOB_DIR = dir;
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = teams.join(",");
  for (const id of teams) await db.insert(tables.organization).values({ id, name: "Inventory", slug: "t-" + id });
});
after(async () => {
  for (const key of ["WAKA_S3_BUCKET_NAME", "S3_BUCKET_NAME", "WAKA_LOCAL_BLOB_DIR", "WAKA_FLAG_PLUGIN_PREVIEW"]) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'plugin-update-check'
    AND split_part(cache_key, ':', 1) IN (${first}, ${second})`);
  await db.delete(tables.organization).where(inArray(tables.organization.id, teams));
  await rm(dir, { recursive: true, force: true });
});

const due = async () => db.execute(sql`UPDATE chat_state_cache SET updated_at = now() - interval '2 days'
  WHERE key_prefix = 'plugin-update-check' AND split_part(cache_key, ':', 1) IN (${first}, ${second})`);
const resume = () => db.execute(sql`UPDATE chat_state_cache SET expires_at = now() - interval '1 second'
  WHERE key_prefix = 'plugin-check-batch' AND cache_key = 'github'`);

function head(commit: string, headers?: HeadersInit) {
  return Response.json({ ref: "refs/heads/team/main", object: { type: "commit", sha: commit } }, { headers });
}

test("one shared lookup, one daily check per installation, backoff and recovery without replacing files", async t => {
  const objects = workspaceBlobStore().objects();
  const selection = await selectPlugin(zipUploadFiles(zipFixture(files("1"))), "");
  assert.ok(selection);
  const installed = new Map<string, Installed>();
  const fixed = { ...selection.plugin, id: randomUUID(), fingerprint: base, enabled: true, installedAt: new Date().toISOString() };
  await registerPluginChecks(first, [fixed, { ...fixed, ...origin, branch: null }, { ...fixed, ...origin, branch: undefined }]);
  const count = () => db.execute(sql`SELECT 1 FROM chat_state_cache WHERE key_prefix = 'plugin-update-check'
    AND starts_with(cache_key, ${first + ":"})`, "objects");
  assert.equal((await count()).length, 0, "ZIP, tag and missing branch never enter the queue");
  for (const org of teams) {
    const result = await installPlugin(objects, org, selection, origin, base);
    assert.ok(result.ok);
    installed.set(org, result.plugin);
    await registerPluginChecks(org, [result.plugin]);
  }
  const item = installed.get(first)!;
  assert.equal((await count()).length, 1);
  const status = async (org = first) => (await pluginCheckSummaries(org, [installed.get(org)!])).get(installed.get(org)!.id);
  const calls: string[] = [];
  let reply: () => Response | Promise<Response> = () => head(base);
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    if (url.endsWith("/git/ref/heads/team/main")) return reply();
    if (url.includes("/git/trees/")) return Response.json({ tree: files("2").map(({ path, data }) => ({
      path, size: data.length, type: "blob", mode: "100644",
      sha: createHash("sha1").update("blob " + data.length + "\0" + data).digest("hex"),
    })) });
    assert.ok(url.startsWith("https://raw.githubusercontent.com/example/shop/" + next + "/"));
    return new Response(files("2").find(f => url.endsWith(f.path))!.data);
  });
  await due();
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<Response>();
  reply = () => { started.resolve(); return finish.promise; };
  const active = runPluginChecks();
  await Promise.race([started.promise, active.then(() => assert.fail("no due job"))]);
  await runPluginChecks();
  assert.equal(calls.length, 1, "a second worker cannot enter the same pass");
  finish.resolve(head(base));
  await active;
  await runPluginChecks();
  assert.equal(calls.length, 1, "same branch for two teams, no tree and no repeat within the day");
  assert.equal((await status())?.changed, false);
  assert.equal((await status(second))?.changed, false);

  reply = () => head(next);
  await due();
  await runPluginChecks();
  assert.equal(calls.length, 5, "one branch, one tree, two files");
  assert.equal((await status())?.version, "2");
  assert.equal((await status(second))?.changed, true);
  assert.equal((await installedPlugins(objects, first))[0].commit, base);
  await due();
  await runPluginChecks();
  assert.equal(calls.length, 6, "unchanged tip reuses even a positive result");
  assert.equal((await status())?.changed, true);

  for (const code of [403, 429]) {
    const before: number = calls.length;
    const checked = [(await status())!, (await status(second))!];
    reply = () => new Response(null, { status: code, headers: { "retry-after": "7200" } });
    await due();
    await runPluginChecks();
    await runPluginChecks();
    assert.equal(calls.length, before + 1);
    const results = [(await status())!, (await status(second))!];
    assert.equal(results.filter(r => r.failedAt).length, 1);
    assert.deepEqual(results.map(r => r.checkedAt), checked.map(r => r.checkedAt));
    assert.ok(results.every(r => r.changed && r.version === "2"));
    const wait = await db.execute(sql`SELECT 1 FROM chat_state_cache WHERE key_prefix = 'plugin-check-batch'
      AND expires_at > now() + interval '119 minutes'`, "objects");
    assert.equal(wait.length, 1);
    await resume();
    reply = () => head(next);
    await due();
    await runPluginChecks();
    assert.equal((await status())?.failedAt, undefined);
    assert.equal((await status(second))?.failedAt, undefined);
  }
  reply = () => new Response(null, { status: 404 });
  await due();
  await runPluginChecks();
  assert.ok((await status())?.failedAt);
  assert.ok((await status(second))?.failedAt, "missing branch does not pause unrelated checks");
  const before: number = calls.length;
  reply = () => head(base, { "x-ratelimit-remaining": "15", "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 6000) });
  await due();
  await runPluginChecks();
  await runPluginChecks();
  assert.equal(calls.length, before + 1);
  assert.equal([(await status()), (await status(second))].filter(r => r?.failedAt).length, 1);
  await resume();

  // A manual success in flight takes precedence over the older scheduled result.
  reply = async () => {
    await savePluginCheck(first, item, Date.now(), { commit: next, changed: true, version: "3" });
    return head(base);
  };
  await due();
  await runPluginChecks();
  assert.equal((await status())?.version, "3");
  const previous = calls.length;
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() - interval '1 day' WHERE
    key_prefix = 'plugin-update-check' AND starts_with(cache_key, ${second + ":"})`);
  assert.equal(await status(second), undefined);
  // A timeout evaluating the flag also returns false. Defer the check without clearing or extending the cached result.
  const saved = await status();
  const queue = async () => (await db.execute<{ expiry: string; deferred: boolean }>(sql`SELECT expires_at::text AS expiry,
    updated_at >= date_trunc('hour', now()) AS deferred FROM chat_state_cache
    WHERE key_prefix = 'plugin-update-check' AND starts_with(cache_key, ${first + ":"})`, "objects"))[0];
  const { expiry } = await queue();
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = "0";
  await due();
  await runPluginChecks();
  assert.equal(calls.length, previous);
  assert.deepEqual(await queue(), { expiry, deferred: true });
  await savePluginCheck(first, item, Date.now(), { commit: base, changed: false });
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = teams.join(",");
  assert.deepEqual(await status(), saved, "a manual check finishing during a flag outage preserves the last result");
  await runPluginChecks();
  assert.equal(calls.length, previous, "skip the deferred item until due again");
  reply = () => head(base);
  await due();
  await runPluginChecks();
  assert.equal((await status())?.changed, false, "checks resume without another admin visit");
  await registerPluginChecks(second, [installed.get(second)!]);
  reply = async () => {
    assert.ok((await changePlugin(objects, first, item.id, null)).ok);
    assert.ok((await replacePlugin(objects, second, installed.get(second)!, selection, origin, "different")).ok);
    return head(base);
  };
  await due();
  await runPluginChecks();
  assert.equal(await status(), undefined, "uninstalled during the request");
  assert.equal(await status(second), undefined, "replaced during the request");
  assert.equal((await pluginCheckSummaries(second, await installedPlugins(objects, second))).size, 0);
});

test("a disabled repository does not delay the next repository in the same batch", async t => {
  const batch = new GitHubCheckBatch();
  const headers = { "x-ratelimit-remaining": "49", "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 3000) };
  t.mock.method(globalThis, "fetch", async (url: string) => url.includes("/shop/")
    ? Response.json({ message: "Repository access blocked", documentation_url: "https://docs.github.com/" }, { status: 403, headers })
    : head(base));
  await assert.rejects(pluginBranchTip(origin.github, origin.branch, batch), /HTTP 403/);
  assert.equal(batch.retryAt, 0);
  assert.equal((await pluginBranchTip(origin.github.replace("shop", "other"), origin.branch, batch)).commit, base);
});

test("an unreadable 403 remains a source error and still respects the quota reserve", async t => {
  const batch = new GitHubCheckBatch();
  const response = new Response("x".repeat(9000), { status: 403, headers: { "x-ratelimit-remaining": "15" } });
  t.mock.method(globalThis, "fetch", async () => response);
  await assert.rejects(pluginBranchTip(origin.github, origin.branch, batch), /HTTP 403/);
  assert.ok(response.bodyUsed);
  assert.ok(batch.stopped);
});

test("quota exhaustion and secondary limits stop new GitHub reads even without Retry-After", async t => {
  const reset = Math.ceil(Date.now() / 1000) + 3000;
  for (const response of [
    new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } }),
    Response.json({ message: "You have exceeded a secondary rate limit." }, { status: 403, headers: { "x-ratelimit-remaining": "47" } }),
    new Response("API rate limit exceeded", { status: 403 }),
    new Response(null, { status: 429 }),
  ]) {
    const batch = new GitHubCheckBatch();
    const fetch = t.mock.method(globalThis, "fetch", async () => response);
    const start = Date.now();
    await assert.rejects(pluginBranchTip(origin.github, origin.branch, batch), GitHubRateLimit);
    assert.ok(batch.retryAt >= (response.headers.has("x-ratelimit-reset") ? reset * 1000 : start + 60_000));
    await assert.rejects(pluginBranchTip(origin.github.replace("shop", "other"), origin.branch, batch), GitHubRateLimit);
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});

test("the background pass has a hard request budget even with no remaining header", async t => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => { requests++; return head(base); });
  const batch = new GitHubCheckBatch();
  for (let i = 0; i < 12; i++) await pluginBranchTip(origin.github.replace("shop", "shop" + i), origin.branch, batch);
  assert.equal(batch.stopped, true);
  await assert.rejects(pluginBranchTip(origin.github, origin.branch, batch));
  assert.equal(requests, 12);
});
