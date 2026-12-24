import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { db } from "./client";
import { connection, connectionToolPolicy } from "./schema";
import {
  bulkSetConnectionToolPolicies, listConnectionToolPolicies, readConnectionToolPolicy, resetConnectionToolPolicies, setConnectionToolPolicy,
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
  const row = await db.query.connectionToolPolicy.findFirst({ where: { connectionId: first.id, actionId } });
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
  await assert.rejects(db.insert(connectionToolPolicy).values({ connectionId: "missing", actionId, mode: "auto" }));
  await setConnectionToolPolicy({ ...target, actionId, mode: "auto" });
  await dropTestOrgs([org]);
  assert.equal((await listConnectionToolPolicies(first.id)).size, 0);
});
