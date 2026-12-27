import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";

import { memberAuth } from "../lib/whatsapp-auth";
import definition from "./custom_api";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
after(() => db.$client.end());

test("each REST method and the setup are tools of their own only without unified integrations", async t => {
  const orgId = await makeTestOrg(), userId = await makeTestUser(), memberId = randomUUID();
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  const saved = process.env;
  t.after(async () => { process.env = saved; await dropTestOrgs([orgId]); await dropTestUsers([userId]); });
  await db.insert(tables.customApi).values({
    organizationId: orgId, name: "Orders", slug: "orders", baseUrl: "https://orders.example", allowedMethods: ["GET", "DELETE"], authType: "bearer", authMeta: {}, credentialsSealed: "sealed",
  });
  const load = (flag: string, more: object = {}) => {
    process.env = { ...saved, WAKA_FLAG_UNIFIED_INTEGRATIONS: flag };
    return dynamicEvaluate(definition)({
      session: { auth: { current: memberAuth("waka-web", { orgId, userId, memberId, ...more }) } }, turn: { id: randomUUID() }, memo: <T>(_: unknown, read: () => T) => read(),
    });
  };
  const names = async (flag: string) => Object.keys(await load(flag) ?? {});
  assert.deepEqual(await names(""), ["create_custom_api", "api_orders_get", "api_orders_delete"]);
  assert.deepEqual(await names("another-team"), ["create_custom_api", "api_orders_get", "api_orders_delete"]);
  assert.deepEqual(await names(orgId), []);
  await assert.rejects(load("", { memberId: "left-the-team" }), "someone who left the team gets no turn");
});
