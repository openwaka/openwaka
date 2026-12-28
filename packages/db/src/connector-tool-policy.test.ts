import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { db } from "./client";
import { connection, customApi, member } from "./schema";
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
