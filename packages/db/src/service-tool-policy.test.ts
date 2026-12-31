import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { db } from "./client";
import { deleteMcpServerForActor } from "./mcp-server";
import { mcpServer } from "./schema";
import { toolPolicyStore } from "./service-tool-policy";

after(() => db.$client.end());

test("overrides are scoped, atomic, resettable and follow their server, team and editor", async t => {
  const organizationId = await makeTestOrg(), user = await makeTestUser();
  t.after(() => dropTestUsers([user]));
  t.after(() => dropTestOrgs([organizationId]));
  const [server] = await db.insert(mcpServer).values({ organizationId, name: "CRM", url: "https://example.test" }).returning();
  const service = toolPolicyStore({ organizationId, source: "social", targetId: "one" });
  const mcp = toolPolicyStore({ organizationId, source: "mcp", targetId: server.id });
  for (const store of [service, mcp]) {
    await store.save(user, [{ actionId: "post", mode: "auto" }]);
    await store.save(user, [{ actionId: "post", mode: "ask" }, { actionId: "list", mode: "off" }]);
    await assert.rejects(store.save(user, [{ actionId: "list", mode: null }, { actionId: "post", mode: "bad" as never }]));
    assert.deepEqual(await store.list(), new Map([["post", "ask"], ["list", "off"]]));
    await store.save(user, [{ actionId: "post", mode: null }]);
    assert.deepEqual([...await store.list()], [["list", "off"]]);
    await store.save(user, "resetAll");
    assert.equal((await store.list()).size, 0);
    await store.save(user, [{ actionId: "post", mode: "off" }]);
  }
  assert.equal((await toolPolicyStore({ organizationId, source: "ads", targetId: "one" }).list()).size, 0);
  assert.equal((await toolPolicyStore({ organizationId, source: "social", targetId: "two" }).list()).size, 0);
  await dropTestUsers([user]);
  assert.equal((await db.query.serviceToolPolicy.findFirst({ where: { organizationId } }))?.updatedByUserId, null);
  assert.deepEqual(await deleteMcpServerForActor(organizationId, server.id, { memberId: "", isAdmin: true }), { status: "deleted", scope: "team" });
  assert.equal((await mcp.list()).size, 0);
  assert.equal((await service.list()).size, 1);
  await dropTestOrgs([organizationId]);
  assert.equal((await service.list()).size, 0);
});
