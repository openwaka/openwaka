import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";

import { memberAuth } from "../lib/whatsapp-auth";
import definition from "./mcp";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
after(() => db.$client.end());

test("MCP servers are connections of their own only without unified integrations", async t => {
  const orgId = await makeTestOrg(), userId = await makeTestUser(), memberId = randomUUID();
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  const saved = process.env;
  t.after(async () => { process.env = saved; await dropTestOrgs([orgId]); await dropTestUsers([userId]); });
  const [server] = await db.insert(tables.mcpServer).values({ organizationId: orgId, name: "CRM", url: "https://crm.example/mcp" }).returning();
  const names = async (flag: string) => {
    process.env = { ...saved, WAKA_FLAG_UNIFIED_INTEGRATIONS: flag };
    return Object.keys(await dynamicEvaluate(definition)({
      session: { auth: { current: memberAuth("waka-web", { orgId, userId, memberId }) } }, turn: { id: randomUUID() }, memo: <T>(_: unknown, read: () => T) => read(),
    }) ?? {});
  };
  assert.deepEqual(await names(""), ["team-mcp-" + server.id]);
  assert.deepEqual(await names("another-team"), ["team-mcp-" + server.id]);
  assert.deepEqual(await names(orgId), []);
});
