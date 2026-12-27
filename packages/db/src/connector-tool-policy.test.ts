import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { db } from "./client";
import { connection, connectionToolPolicy, customApi, customApiToolPolicy, member, serviceToolPolicy } from "./schema";
import { deleteCustomApi, lockCustomApi, saveCustomApiOverrides, updateCustomApi, customApiOverrides } from "./custom-api";
import {
  bulkSetConnectionToolPolicies, deleteConnections, listConnectionToolPolicies, readConnectionToolPolicy, resetConnectionToolPolicies, setConnectionToolPolicy,
} from "./connector-tool-policy";

after(() => db.$client.end());

test("account overrides preserve canonical order, roll back together and follow account deletion", async t => {
  const org = await makeTestOrg();
  const editor = await makeTestUser();
  t.after(() => dropTestUsers([editor]));
  const [first, other] = await db.insert(connection).values(["Shop", "Outlet"].map(accountLabel => ({
    organizationId: org, remoteUserId: org, provider: "shop", accountLabel,
  }))).returning();
  const target = { connectionId: first.id, updatedByUserId: editor };
  const actionId = "shop.send";
  assert.equal(await readConnectionToolPolicy(first.id, actionId), null);
  await setConnectionToolPolicy({ ...target, actionId, mode: "auto" });
  await bulkSetConnectionToolPolicies({ ...target, updates: [{ actionId, mode: "ask" }, { actionId: "alias", mode: "off" }] });
  assert.equal(await readConnectionToolPolicy(first.id, [actionId, "alias"]), "ask");
  assert.equal(await readConnectionToolPolicy(first.id, ["absent", "alias"]), "off");
  assert.equal(await readConnectionToolPolicy(other.id, actionId), null);
  const row = await db.query.serviceToolPolicy.findFirst({ where: { organizationId: org, source: "connector", targetId: first.id, actionId } });
  assert.equal(row?.updatedByUserId, editor);
  assert.ok(row?.updatedAt instanceof Date);
  await assert.rejects(bulkSetConnectionToolPolicies({ ...target, updates: [
    { actionId, mode: null }, { actionId: "invalid", mode: "wrong" as never },
  ] }));
  assert.equal(await readConnectionToolPolicy(first.id, actionId), "ask");
  await setConnectionToolPolicy({ ...target, actionId, mode: null });
  assert.deepEqual([...await listConnectionToolPolicies(first.id)], [["alias", "off"]]);
  await resetConnectionToolPolicies(first.id);
  assert.equal((await listConnectionToolPolicies(first.id)).size, 0);
  await assert.rejects(setConnectionToolPolicy({ ...target, connectionId: "missing", actionId, mode: "auto" }), /no longer exists/);
  const saved = async () => (await db.query.serviceToolPolicy.findMany({ where: { organizationId: org } })).map(row => row.targetId);
  for (const { id } of [first, other]) await setConnectionToolPolicy({ connectionId: id, updatedByUserId: editor, actionId, mode: "auto" });
  assert.equal(await deleteConnections(eq(connection.id, first.id)), 1);
  assert.deepEqual(await saved(), [other.id], "only the deleted account loses its settings");
  await dropTestOrgs([org]);
  assert.deepEqual(await saved(), []);
});

test("a REST API's overrides follow its methods and go with it", async t => {
  const organizationId = await makeTestOrg(), userId = await makeTestUser();
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers([userId]); });
  await db.insert(member).values({ id: randomUUID(), organizationId, userId, role: "admin" });
  const [api] = await db.insert(customApi).values({
    organizationId, name: "Orders", slug: "orders", baseUrl: "https://example.test", authType: "bearer", authMeta: {}, allowedMethods: ["GET", "POST"],
  }).returning();
  await db.transaction(async tx => {
    const row = await lockCustomApi(tx, { organizationId, userId }, api.id);
    await saveCustomApiOverrides(tx, row!, userId, [{ actionId: "GET", mode: "ask" }, { actionId: "POST", mode: "off" }]);
  });
  assert.deepEqual(await customApiOverrides(api.id), { GET: "ask", POST: "off" });
  await db.transaction(tx => updateCustomApi(tx, api, { allowedMethods: ["GET"] }));
  assert.deepEqual(await customApiOverrides(api.id), { GET: "ask" });
  assert.equal(await deleteCustomApi("another-team", api.id), undefined);
  assert.equal((await deleteCustomApi(organizationId, api.id))?.id, api.id);
  assert.deepEqual(await db.query.serviceToolPolicy.findMany({ where: { organizationId } }), []);
});

test("the migration copies every override and keeps a newer one", async t => {
  const organizationId = await makeTestOrg(), userId = await makeTestUser();
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers([userId]); });
  const [account] = await db.insert(connection).values({ organizationId, remoteUserId: organizationId, provider: "shop", accountLabel: "Shop" }).returning();
  const [api] = await db.insert(customApi).values({
    organizationId, name: "Orders", slug: "orders", baseUrl: "https://example.test", authType: "bearer", authMeta: {}, allowedMethods: ["GET"],
  }).returning();
  const updatedAt = new Date("2026-12-01T00:00:00Z"), author = { updatedByUserId: userId, updatedAt };
  await db.insert(connectionToolPolicy).values([
    { connectionId: account.id, actionId: "shop.list", mode: "off", ...author }, { connectionId: account.id, actionId: "shop.send", mode: "auto", ...author },
  ]);
  await db.insert(customApiToolPolicy).values({ customApiId: api.id, method: "GET", mode: "ask", ...author });
  await setConnectionToolPolicy({ connectionId: account.id, updatedByUserId: userId, actionId: "shop.send", mode: "ask" });
  const folder = new URL("../drizzle/", import.meta.url);
  const name = readdirSync(folder).find(entry => entry.endsWith("_unified_tool_policy"))!;
  for (const statement of readFileSync(new URL(name + "/migration.sql", folder), "utf8").split("--> statement-breakpoint").slice(1)) await db.execute(sql.raw(statement));
  const rows = await db.select().from(serviceToolPolicy).where(eq(serviceToolPolicy.organizationId, organizationId)).orderBy(serviceToolPolicy.actionId);
  assert.deepEqual(rows.map(row => [row.source, row.targetId, row.actionId, row.mode]), [
    ["custom_api", api.id, "GET", "ask"], ["connector", account.id, "shop.list", "off"], ["connector", account.id, "shop.send", "ask"],
  ]);
  assert.deepEqual([rows[1].updatedByUserId, rows[1].updatedAt], [userId, updatedAt]);
});
