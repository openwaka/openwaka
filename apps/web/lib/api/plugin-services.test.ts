import { startFakeMcpServer } from "@waka/connector-client/testing";
import { db, pluginToolReviewPrefix, openMcpOAuth, sealMcpHeaders, syncPluginServices, tables, toolPolicyStore, updateMcpServer, deleteMcpServerForActor, readMcpServer, listMcpServers } from "@waka/db";
import { makeTestOrg, makeTestUser, dropTestOrgs, dropTestUsers, zipFixture } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { completeMcpOAuth } from "./mcp-oauth";
import { managePluginService } from "./plugin-service-admin";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { withMcpServer } from "../mcp-session";
import { docDataAccess } from "./doc-data";
import { listReadyMcpServers } from "../mcp-oauth-lock";
import { workspaceBlobStore } from "./blob-runtime";
import { selectPlugin } from "./plugin-preview";
import { changePlugin, installedPlugins, installPlugin, replacePlugin } from "./plugin-store";
import { zipUploadFiles } from "./skill-upload";

const original = process.env;
const team = randomUUID(), person = randomUUID(), service = tables.mcpServer;
const endpoint = "https://inventory.example.org/tools";
let dir: string;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "plugin-services-"));
  process.env = { ...original, WAKA_FLAG_PLUGIN_PREVIEW: team, WAKA_LOCAL_BLOB_DIR: dir,
    WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: team, WAKA_MCP_ALLOW_PRIVATE: "1", BETTER_AUTH_URL: "http://localhost:3000",
    CHANNEL_SECRET_KEY: "web-mcp-oauth-test-secret-32-chr" };
  delete process.env.WAKA_S3_BUCKET_NAME;
  delete process.env.S3_BUCKET_NAME;
  await makeTestOrg(team);
  await makeTestUser(person);
  await db.insert(tables.member).values({ id: person, userId: person, organizationId: team, role: "admin" });
});
after(async () => {
  process.env = original;
  await dropTestOrgs([team]);
  await dropTestUsers([person]);
  await rm(dir, { recursive: true, force: true });
  await db.$client.end();
});

async function sample(url = endpoint) {
  const version = "https://agent-plugins.org/schemas/1.1.0/";
  const selected = await selectPlugin(zipUploadFiles(zipFixture([
    { path: "plugin.json", data: JSON.stringify({ name: "shop", $schema: version + "plugin.schema.json" }) },
    { path: "skills/stats/SKILL.md", data: "---\nname: count\ndescription: Count orders.\n---\nCount items." },
    { path: "mcp.json", data: JSON.stringify({ $schema: version + "mcp.schema.json", mcpServers: {
      ...(url && { inventory: { type: "streamable-http", url, headers: { Authorization: "never-use-package-credentials" } } }),
      local: { type: "stdio", command: "ignored" }, old: { type: "sse", url: endpoint },
    } }) },
  ])), "");
  assert.ok(selected);
  return selected;
}

const services = (id: string) => db.query.mcpServer.findMany({ where: { organizationId: team, pluginInstallationId: id } });

test("install, pause, update and remove an owned service without changing an independent connection", async () => {
  const objects = workspaceBlobStore().objects();
  const [independent] = await db.insert(service).values({ organizationId: team, name: "inventory", url: endpoint }).returning();
  const install = async () => {
    const result = await installPlugin(objects, team, await sample(), {}, "a".repeat(64));
    assert.ok(result.ok);
    return result.plugin;
  };
  const item = await install();
  const [row, other] = await services(item.id);
  assert.ok(row && !other);
  assert.equal(row.name, "inventory 2");
  assert.equal(row.pluginServerName, "inventory");
  assert.equal(row.enabled, false);
  assert.equal(row.allowExternalChannels, false);
  assert.equal(row.ownerMemberId, null);
  assert.equal(row.oauthCiphertext, null);
  assert.equal(row.headersCiphertext, null);
  assert.ok(!JSON.stringify(await installedPlugins(objects, team)).includes("never-use-package"));
  assert.deepEqual((await listMcpServers(team)).map(s => s.id), [independent.id]);
  assert.equal(await readMcpServer(team, row.id), null);
  const admin = { memberId: "admin", isAdmin: true };
  assert.equal((await updateMcpServer(team, row.id, { url: endpoint + "/other" }, admin)).ok, false);
  assert.equal((await updateMcpServer(team, row.id, { enabled: true }, admin)).ok, false);
  assert.notEqual((await deleteMcpServerForActor(team, row.id, admin)).status, "deleted");
  await db.update(service).set({ enabled: true, headersCiphertext: "saved" }).where(eq(service.id, row.id));
  const modes = toolPolicyStore({ organizationId: team, source: "mcp", targetId: row.id });
  const doc = () => docDataAccess(team, { memberId: person, operation: "lookup", mcpServerId: row.id, customApiId: null, connectionId: null });
  assert.equal(await doc(), null, "new tools are off until an admin allows them");
  await modes.save(person, [{ actionId: "lookup", mode: "auto" }]);
  assert.equal((await doc())?.kind, "mcp");
  const visible = async () => (await listReadyMcpServers(team)).map(s => s.id);
  assert.ok((await visible()).includes(row.id));
  await changePlugin(objects, team, item.id, false);
  assert.equal(await doc(), null);
  assert.deepEqual(await visible(), [independent.id]);
  await changePlugin(objects, team, item.id, true);
  assert.ok((await visible()).includes(row.id));
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = "0";
  assert.deepEqual(await visible(), [independent.id]);
  assert.equal(await doc(), null);
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = team;
  const indexKey = team + "/meta/plugins.json";
  const snapshot = (await objects.get(indexKey))!;
  await objects.put(indexKey, Buffer.from("[broken"));
  assert.deepEqual(await visible(), [independent.id]);
  assert.equal(await doc(), null);
  await objects.put(indexKey, snapshot.bytes);
  await modes.save(person, [{ actionId: "lookup", mode: "ask" }]);
  assert.equal(await doc(), null);
  const replace = async (url: string) => {
    const [current] = await installedPlugins(objects, team);
    const updated = await replacePlugin(objects, team, current, await sample(url), {}, randomUUID());
    assert.ok(updated.ok);
    return services(item.id);
  };
  const [retained] = await replace(endpoint);
  assert.equal(retained.id, row.id);
  assert.equal(retained.headersCiphertext, "saved");
  assert.equal((await modes.list()).get("lookup"), "ask");
  const [fresh] = await replace(endpoint + "/changed");
  assert.notEqual(fresh.id, row.id);
  assert.equal(fresh.enabled, false);
  assert.equal(fresh.headersCiphertext, null);
  assert.equal((await modes.list()).size, 0);
  assert.deepEqual(await replace(""), []);
  const [again] = await replace(endpoint);
  await db.update(service).set({ oauthCiphertext: "grant" }).where(eq(service.id, again.id));
  assert.ok((await changePlugin(objects, team, item.id, null)).ok);
  assert.deepEqual(await services(item.id), []);
  const second = await install();
  assert.notEqual(second.id, item.id);
  assert.equal((await services(second.id))[0].oauthCiphertext, null);
  assert.deepEqual(await db.query.mcpServer.findFirst({ where: { id: independent.id } }), independent);
  await changePlugin(objects, team, second.id, null);
});

test("a failed publication stays unavailable, can be repaired and can be uninstalled again after an interrupted cleanup", async t => {
  const objects = workspaceBlobStore().objects(), key = team + "/meta/plugins.json";
  const put = objects.put.bind(objects);
  let writes = 0;
  t.mock.method(objects, "put", async (...args: Parameters<typeof put>) => {
    if (args[0] === key && ++writes === 2) throw new Error("interrupted");
    return put(...args);
  });
  const selected = await sample();
  await assert.rejects(installPlugin(objects, team, selected, {}, "b".repeat(64)), /interrupted/);
  const [item] = await installedPlugins(objects, team);
  assert.ok(item.servicesPending);
  const [row] = await services(item.id);
  assert.equal(row.enabled, false);
  await db.update(service).set({ enabled: true, oauthCiphertext: "temporary" }).where(eq(service.id, row.id));
  assert.ok(!(await listReadyMcpServers(team)).some(s => s.id === row.id));
  assert.ok((await changePlugin(objects, team, item.id, false)).ok);
  assert.ok(!(await installedPlugins(objects, team))[0].servicesPending);
  assert.deepEqual((await services(item.id)).map(s => s.id), [row.id]);
  t.mock.method(objects, "delete", async () => { throw new Error("remove interrupted"); }, { times: 1 });
  await assert.rejects(changePlugin(objects, team, item.id, null), /remove interrupted/);
  assert.deepEqual(await services(item.id), []);
  assert.ok((await installedPlugins(objects, team))[0].removing);
  assert.equal((await changePlugin(objects, team, item.id, true)).ok, false);
  assert.ok((await changePlugin(objects, team, item.id, null)).ok);
  assert.deepEqual(await installedPlugins(objects, team), []);
});

test("an uninstall that wins before registration does not leave a service behind", async t => {
  const objects = workspaceBlobStore().objects(), key = team + "/meta/plugins.json";
  const put = objects.put.bind(objects);
  let id: string | undefined;
  t.mock.method(objects, "put", async (...args: Parameters<typeof put>) => {
    const result = await put(...args);
    if (args[0] === key && !id) {
      id = (await installedPlugins(objects, team))[0].id;
      assert.ok((await changePlugin(objects, team, id, null)).ok);
    }
    return result;
  });
  assert.equal((await installPlugin(objects, team, await sample(), {}, "c".repeat(64))).ok, false);
  assert.ok(id);
  assert.deepEqual(await services(id), []);
  assert.deepEqual(await installedPlugins(objects, team), []);
});

test("unsafe server declarations are skipped while the package's skill stays usable", async () => {
  for (const url of ["http://inventory.example.org", "https://member@example.org/", endpoint + "?api_key=fixture"]) {
    const selected = await sample(url);
    assert.equal(selected.plugin.skills.length, 1);
    assert.equal(selected.endpoints.size, 0);
    assert.ok(selected.plugin.skipped.some(s => s.name === "inventory" && s.reason === "invalid_server"));
  }
});

test("reading the package index holds no transaction and a completed removal invalidates a stale read", async () => {
  const id = randomUUID();
  let reads = 0;
  const result = await syncPluginServices(team, id, new Map([["inventory", endpoint]]), async () => {
    if (++reads !== 1) return false;
    const check = await db.execute<{ free: boolean }>(sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${"plugin-services:" + id}, 0)) AS free`, "objects");
    assert.equal(check[0]?.free, true);
    assert.ok(await syncPluginServices(team, id, new Map(), async () => true));
    return true;
  });
  assert.equal(result, false);
  assert.equal(reads, 2);
  assert.deepEqual(await services(id), []);
  const pending = () => db.query.chatStateCache.findMany({ where: { keyPrefix: "plugin-services:" + team + ":" + id } });
  assert.deepEqual(await pending(), []);
  await assert.rejects(syncPluginServices(team, id, new Map(), async () => { throw new Error("index offline"); }), /index offline/);
  assert.deepEqual(await pending(), []);
});

async function serviceFixture(url: string) {
  const objects = workspaceBlobStore().objects();
  const selected = await sample();
  // Pin the local provider in this fixture only. Uploaded packages still require a public HTTPS URL.
  selected.plugin.connections[0].domain = new URL(url).host;
  selected.endpoints.set("inventory", url);
  const installed = await installPlugin(objects, team, selected, {}, "d".repeat(64));
  assert.ok(installed.ok);
  const installation = installed.plugin.id;
  const row = async () => (await services(installation))[0];
  const { id } = await row();
  const actor = { organizationId: team, userId: person, role: "admin" };
  const send = (body: object, who = actor) => managePluginService(who, installation, id, body, AbortSignal.timeout(10_000));
  const update = async (body: object) => send({ ...body, version: (await row()).updatedAt.getTime() });
  const toggle = (value: boolean | null) => changePlugin(objects, team, installation, value);
  const policies = toolPolicyStore({ organizationId: team, source: "mcp", targetId: id });
  return { id, row, actor, send, update, toggle, policies };
}

test("a plugin login is bound to this admin, installation and grant, then requires a fresh tool review", async t => {
  const tools: Array<{ name: string; annotations: Record<string, boolean> }> = [
    { name: "today", annotations: { readOnlyHint: true } },
    { name: "other", annotations: { readOnlyHint: true, destructiveHint: true } },
  ];
  const fake = await startFakeMcpServer({ tools, oauth: { dynamicRegistration: false } });
  t.after(fake.close);
  const f = await serviceFixture(fake.url);
  t.after(async () => { if (await f.row()) await f.toggle(null); });
  const registration = { clientId: "inventory-test-app", clientSecret: "local-synthetic-secret" };
  const ready = async () => (await listReadyMcpServers(team)).some(s => s.id === f.id);
  const begin = async () => {
    const response = await f.update({ action: "oauth", registration });
    assert.equal(response.status, 200);
    const { authorizationUrl } = await response.json();
    assert.ok(!authorizationUrl.includes(registration.clientSecret));
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const approved = await fetch(authorizationUrl, { redirect: "manual" });
    const callback = new URL(approved.headers.get("location")!);
    return async (role = "admin", deny = false) => {
      if (deny) {
        callback.searchParams.delete("code");
        callback.searchParams.set("error", "access_denied");
      }
      await completeMcpOAuth(new Request(callback, { headers: { cookie } }), process.env,
        async () => ({ ok: true, actor: { ...f.actor, role } }));
    };
  };
  assert.equal((await f.send({ action: "review" }, { ...f.actor, userId: randomUUID() })).status, 403);
  assert.equal((await f.update({ action: "oauth" })).status, 502);
  await db.update(service).set({ headersCiphertext: sealMcpHeaders({ Authorization: "Bearer old" }) }).where(eq(service.id, f.id));
  await (await begin())("admin", true);
  assert.equal((await f.row()).headersCiphertext, null);
  assert.equal((await f.send({ action: "review" })).status, 409);
  const asMember = await begin();
  const changeRole = (role: string) => db.update(tables.member).set({ role }).where(eq(tables.member.id, person));
  await changeRole("member");
  try {
    await asMember("member");
    assert.equal((await f.send({ action: "review" })).status, 403);
  } finally { await changeRole("admin"); }
  const expired = await begin();
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 11 * 60_000);
  try { await expired(); } finally { clock.mock.restore(); }
  assert.equal(fake.requests.filter(r => r["content-type"]?.includes("x-www-form-urlencoded")).length, 0);
  assert.equal((await f.send({ action: "review" })).status, 409);
  await (await begin())();
  assert.equal(fake.oauth!.registrations.length, 0);
  const encrypted = (await f.row()).oauthCiphertext!;
  assert.ok(!encrypted.includes(registration.clientSecret));
  assert.ok(openMcpOAuth(encrypted).grant);
  assert.equal(await ready(), false);
  const review = async () => {
    const result = await f.send({ action: "review" });
    assert.equal(result.status, 200);
    return result.json();
  };
  const first = await review();
  assert.deepEqual(first.tools.map((tool: { mode: string }) => tool.mode), ["off", "off"]);
  assert.equal(first.external, false);
  assert.deepEqual(first.tools.map((tool: { impact: string }) => tool.impact), ["read", "destructive"]);
  const allow = { action: "allow", review: first.review, external: true, choices: [{ actionId: "today", mode: "auto" }] };
  assert.equal((await f.send({ ...allow, choices: [{ actionId: "unknown", mode: "ask" }] })).status, 400);
  // Changed declarations require another look, even if tool names have not changed.
  tools[0].annotations = { readOnlyHint: false };
  assert.equal((await f.send(allow)).status, 409);
  assert.equal(await ready(), false);
  assert.equal((await review()).tools[0].impact, "write");
  tools[0].annotations = { readOnlyHint: true };
  tools.push({ name: "tomorrow", annotations: {} });
  assert.equal((await review()).tools[2].impact, "unknown");
  assert.equal((await f.send(allow)).status, 409);
  assert.equal((await f.send({ ...allow, review: (await review()).review })).status, 200);
  assert.equal(fake.calls.length, 0);
  assert.equal(await ready(), true);
  assert.equal((await f.row()).allowExternalChannels, true);
  assert.deepEqual((await review()).tools.map((tool: { mode: string }) => tool.mode), ["auto", "off", "off"]);
  // Automatic renewal keeps the same account and the team's saved tool list.
  tools.push({ name: "added_later", annotations: {} });
  const additions = (view: typeof first) => view.tools.filter((tool: { isNew?: boolean }) => tool.isNew)
    .map((tool: { actionId: string; mode: string }) => [tool.actionId, tool.mode]);
  assert.deepEqual(additions(await review()), [["added_later", "off"]]);
  const beforeRefresh = await f.row();
  const later = Date.now() + 3_600_000;
  const forward = t.mock.method(Date, "now", () => later);
  try {
    assert.deepEqual(additions(await review()), [["added_later", "off"]]);
  } finally { forward.mock.restore(); }
  assert.equal(fake.oauth!.refreshes, 1);
  const renewed = await review();
  assert.deepEqual(additions(renewed), [["added_later", "off"]]);
  assert.equal((await f.row()).updatedAt.getTime(), beforeRefresh.updatedAt.getTime());
  assert.equal((await f.send({ ...allow, review: renewed.review })).status, 200);
  assert.deepEqual(additions(await review()), []);
  assert.equal(fake.calls.length, 0);
  await withMcpServer(team, await f.row(), { source: "agent", timeoutMs: 5_000, signal: AbortSignal.timeout(5_000) },
    session => session.callTool("today", {}));
  assert.equal(fake.calls[0].name, "today");
  await f.toggle(false);
  assert.equal(await ready(), false);
  assert.equal((await f.send({ action: "review" })).status, 404);
  await f.toggle(true);
  assert.equal(await ready(), true);
  assert.equal((await f.update({ action: "disable" })).status, 200);
  assert.equal((await f.row()).allowExternalChannels, false);
  const pending = await begin();
  assert.equal((await f.policies.list()).size, 0);
  await f.toggle(null);
  const count = fake.requests.length;
  await pending();
  assert.equal(fake.requests.length, count);
  assert.equal(await f.row(), undefined);
  assert.equal((await f.policies.list()).size, 0);
});

test("key changes are tested first, leave no old grant and cannot apply an old approval", async t => {
  const value = "local-sample-inventory-key";
  const fake = await startFakeMcpServer({ tools: [{ name: "lookup", description: "Key " + value }], requireHeaders: { "x-api-key": value } });
  t.after(fake.close);
  const f = await serviceFixture(fake.url);
  t.after(async () => { if (await f.row()) await f.toggle(null); });
  await db.update(service).set({ oauthCiphertext: "previous" }).where(eq(service.id, f.id));
  const events = captureProductEvents(t);
  const key = { action: "key", header: "X-API-Key", value };
  assert.equal((await f.update({ ...key, value: "refused" })).status, 502);
  assert.equal((await f.row()).oauthCiphertext, "previous");
  assert.equal((await events.next()).event, "waka_connection_started");
  assert.equal((await events.next()).event, "waka_connection_failed");
  assert.equal((await f.update(key)).status, 200);
  assert.equal((await f.row()).oauthCiphertext, null);
  assert.ok((await f.row()).headersCiphertext);
  assert.equal((await events.next()).event, "waka_connection_started");
  const connected = await events.next();
  assert.equal(connected.event, "waka_connector_connected");
  assert.deepEqual(ownProperties(connected), {
    source: "web", product: "waka", org_id: team, connector: "custom_mcp", auth: "headers", scope: "team", reconnect: false,
  });
  const view = await (await f.send({ action: "review" })).json();
  assert.ok(!JSON.stringify(view).includes(value));
  assert.equal((await f.update(key)).status, 200);
  assert.equal((await f.send({ action: "allow", choices: [{ actionId: "lookup", mode: "auto" }], external: false, review: view.review })).status, 409);
  assert.equal((await f.row()).enabled, false);
  await f.toggle(null);
});

test("a team's last confirmed list includes tools left off and only follows that version of the connection", async t => {
  const tools = [{ name: "today" }, { name: "yesterday" }];
  const fake = await startFakeMcpServer({ tools });
  t.after(fake.close);
  const f = await serviceFixture(fake.url);
  const second = randomUUID();
  await makeTestUser(second);
  await db.insert(tables.member).values({ id: second, userId: second, organizationId: team, role: "admin" });
  t.after(async () => {
    if (await f.row()) await f.toggle(null);
    await dropTestUsers([second]);
  });
  const record = () => db.query.chatStateCache.findFirst({ where: { keyPrefix: pluginToolReviewPrefix(team), cacheKey: f.id } });
  const key = { action: "key", value: "sample-inventory" };
  assert.equal((await f.update(key)).status, 200);
  const review = async (userId = person) => {
    const result = await f.send({ action: "review" }, { ...f.actor, userId });
    assert.equal(result.status, 200);
    return result.json();
  };
  const added = (view: { tools: { actionId: string; isNew?: boolean; mode: string }[] }) =>
    view.tools.filter(tool => tool.isNew).map(tool => [tool.actionId, tool.mode]);
  const save = async (view: { review: string }) => f.send({ action: "allow", review: view.review,
    choices: [{ actionId: "today", mode: "ask" }], external: false });
  const first = await review();
  assert.deepEqual(added(first), []);
  assert.equal((await save(first)).status, 200);
  assert.deepEqual(added(await review()), []);
  const prior = await record();
  assert.ok(prior);
  assert.deepEqual(JSON.parse(prior.value).names, ["today", "yesterday"]);
  tools.push({ name: "tomorrow" });
  const changed = await review(second);
  assert.deepEqual(added(changed), [["tomorrow", "off"]]);
  // Closing the dialog and rejecting a stale save must both leave the last confirmed list intact.
  tools.push({ name: "next_week" });
  assert.equal((await save(changed)).status, 409);
  assert.deepEqual(await record(), prior);
  const next = await review();
  assert.deepEqual(added(next), [["tomorrow", "off"], ["next_week", "off"]]);
  assert.equal((await save(next)).status, 200);
  assert.deepEqual(added(await review(second)), []);
  assert.deepEqual([...(await f.policies.list())], [["today", "ask"]]);
  tools.push({ name: "next_month" });
  assert.deepEqual(added(await review()), [["next_month", "off"]]);
  const lastConfirmed = await record();
  assert.equal((await f.update({ action: "disable" })).status, 200);
  assert.deepEqual(await record(), lastConfirmed);
  tools.push({ name: "later" });
  assert.deepEqual(added(await review()), []);
  assert.equal((await f.update(key)).status, 200);
  assert.deepEqual(added(await review()), []);
  assert.equal(fake.calls.length, 0);
  await f.toggle(null);
  assert.equal(await record(), undefined);
});
