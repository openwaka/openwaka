import { db, syncPluginServices, tables, toolPolicyStore, updateMcpServer, deleteMcpServerForActor, readMcpServer, listMcpServers } from "@waka/db";
import { makeTestOrg, makeTestUser, dropTestOrgs, dropTestUsers, zipFixture } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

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
  process.env = { ...original, WAKA_FLAG_PLUGIN_PREVIEW: team, WAKA_LOCAL_BLOB_DIR: dir };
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
