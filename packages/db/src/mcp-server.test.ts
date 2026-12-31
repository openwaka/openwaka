import { hasDatabaseError } from "./client";
import * as tables from "./schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { db } from "./client.ts";
import {
  createMcpServer,
  deleteMcpServerForActor,
  listEnabledMcpServers,
  listMcpServers,
  normalizeMcpServerName,
  openMcpHeaders,
  openMcpOAuth,
  readMcpServer,
  sealMcpHeaders,
  sealMcpOAuth,
  updateMcpServer,
  withMcpOAuthLock,
} from "./mcp-server.ts";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";

const env = { CHANNEL_SECRET_KEY: "test-secret-key-for-mcp-headers" } as NodeJS.ProcessEnv;
const orgIds: string[] = [];
const userId = `user_${randomUUID()}`;

before(async () => {
  await makeTestUser(userId);
});

after(async () => {
  await dropTestOrgs(orgIds);
  await dropTestUsers([userId]);
  await db.$client.end();
});

async function org(): Promise<string> {
  const id = await makeTestOrg(`org_${randomUUID().slice(0, 8)}`);
  orgIds.push(id);
  return id;
}

describe("mcp servers", () => {
  it("normalizes names", () => {
    assert.equal(normalizeMcpServerName("  Linear   prod "), "Linear prod");
    assert.equal(normalizeMcpServerName(""), null);
    assert.equal(normalizeMcpServerName("x".repeat(41)), null);
    assert.equal(normalizeMcpServerName("a\u0007b"), null);
    assert.equal(normalizeMcpServerName(3), null);
  });

  it("seals headers so only the ciphertext is stored, and round-trips them", () => {
    const sealed = sealMcpHeaders({ Authorization: "Bearer s3cret" }, env);
    assert.ok(sealed);
    assert.doesNotMatch(sealed!, /s3cret/);
    assert.deepEqual(openMcpHeaders(sealed, env), { Authorization: "Bearer s3cret" });
    assert.equal(sealMcpHeaders({}, env), null);
    assert.deepEqual(openMcpHeaders(null, env), {});
  });

  it("keeps names unique per team, scopes every read and write to the team, and lists enabled ones by name", async () => {
    const organizationId = await org();
    const otherOrg = await org();
    const first = await createMcpServer({ organizationId, createdByUserId: userId, name: "Zeta", url: "https://z.example.com/mcp", headersCiphertext: null });
    assert.equal(first.ok, true);
    assert.deepEqual(
      await createMcpServer({ organizationId, createdByUserId: userId, name: "Zeta", url: "https://other.example.com/mcp", headersCiphertext: null }),
      { ok: false, error: "name_taken" },
    );
    const other = await createMcpServer({ organizationId: otherOrg, createdByUserId: userId, name: "Zeta", url: "https://z.example.com/mcp", headersCiphertext: null });
    assert.equal(other.ok, true);
    const second = await createMcpServer({ organizationId, createdByUserId: userId, name: "Alpha", url: "https://a.example.com/mcp", headersCiphertext: "v1:x" });
    assert.ok(first.ok && second.ok && other.ok);

    assert.deepEqual((await listEnabledMcpServers(organizationId)).map((row) => row.name), ["Alpha", "Zeta"]);
    assert.deepEqual(await updateMcpServer(organizationId, first.id, { name: "Alpha" }), { ok: false, error: "name_taken" });
    assert.deepEqual(await updateMcpServer(organizationId, first.id, { enabled: false }), { ok: true, id: first.id });
    assert.deepEqual((await listEnabledMcpServers(organizationId)).map((row) => row.name), ["Alpha"]);
    assert.deepEqual((await listMcpServers(organizationId)).map((row) => [row.name, row.enabled, row.createdBy?.id]), [
      ["Zeta", false, userId],
      ["Alpha", true, userId],
    ]);

    // Treat ids belonging to another team as nonexistent.
    assert.equal(await readMcpServer(organizationId, other.id), null);
    assert.deepEqual(await updateMcpServer(organizationId, other.id, { enabled: false }), { ok: false, error: "not_found" });
    assert.deepEqual(await deleteMcpServerForActor(organizationId, other.id, { memberId: "", isAdmin: true }), { status: "not_found" });
    assert.equal((await readMcpServer(otherOrg, other.id))?.enabled, true);

    // An omitted credential can be kept on the same origin only.
    assert.deepEqual(await updateMcpServer(organizationId, second.id, { url: "https://a2.example.com/mcp" }),
      { ok: false, error: "auth_required" });
    assert.equal((await readMcpServer(organizationId, second.id))?.url, "https://a.example.com/mcp");
    await updateMcpServer(organizationId, second.id, { url: "https://a.example.com/new" });
    assert.equal((await readMcpServer(organizationId, second.id))?.headersCiphertext, "v1:x");
    await updateMcpServer(organizationId, second.id, { headersCiphertext: null });
    assert.equal((await readMcpServer(organizationId, second.id))?.headersCiphertext, null);

    assert.deepEqual(await deleteMcpServerForActor(organizationId, second.id, { memberId: "", isAdmin: true }), { status: "deleted", scope: "team" });
    assert.equal(await readMcpServer(organizationId, second.id), null);
  });

  it("keeps the server when the user who added it is deleted, and drops it with the team", async () => {
    const organizationId = await org();
    const adder = `user_${randomUUID()}`;
    await makeTestUser(adder);
    const created = await createMcpServer({ organizationId, createdByUserId: adder, name: "Kept", url: "https://k.example.com/mcp", headersCiphertext: null });
    assert.ok(created.ok);
    await dropTestUsers([adder]);
    const row = await readMcpServer(organizationId, created.id);
    assert.equal(row?.createdBy, null);
    await dropTestOrgs([organizationId]);
    assert.equal(await db.$count(tables.mcpServer, eq(tables.mcpServer.id, created.id)), 0);
  });

  it("stores OAuth grants encrypted and never together with static headers", async () => {
    const sealed = sealMcpOAuth({ tokens: { accessToken: "at-secret-value" } }, env);
    assert.doesNotMatch(sealed, /at-secret-value/);
    assert.deepEqual(openMcpOAuth(sealed, env), { tokens: { accessToken: "at-secret-value" } });

    const organizationId = await org();
    const created = await createMcpServer({ organizationId, createdByUserId: userId, name: "Notes", url: "https://notes.example.com/mcp", headersCiphertext: null, oauthCiphertext: sealed });
    assert.ok(created.ok);
    const id = created.ok ? created.id : "";
    assert.equal((await listEnabledMcpServers(organizationId))[0]!.oauthCiphertext, sealed);
    await assert.rejects(() => updateMcpServer(organizationId, id, { headersCiphertext: sealMcpHeaders({ "X-Key": "k" }, env) }), (error: unknown) => hasDatabaseError(error, "23514", "mcp_server_one_auth_check"));
    const switched = await updateMcpServer(organizationId, id, { headersCiphertext: sealMcpHeaders({ "X-Key": "k" }, env), oauthCiphertext: null });
    assert.ok(switched.ok);
  });

  it("serializes OAuth refreshes on the row lock and scopes them to the team", async () => {
    const organizationId = await org();
    const created = await createMcpServer({ organizationId, createdByUserId: userId, name: "Locked", url: "https://lock.example.com/mcp", headersCiphertext: null, oauthCiphertext: sealMcpOAuth({ n: 0 }, env) });
    const id = created.ok ? created.id : "";
    const bump = () =>
      withMcpOAuthLock(
        organizationId,
        id,
        async (state) => {
          const n = Number(state!.n);
          await new Promise((resolve) => setTimeout(resolve, 150));
          return { value: n + 1, next: { n: n + 1 } };
        },
        env,
      );
    const results = await Promise.all([bump(), bump()]);
    assert.deepEqual(results.map((item) => item!.value).sort(), [1, 2]);
    const row = await readMcpServer(organizationId, id);
    assert.deepEqual(openMcpOAuth(row!.oauthCiphertext!, env), { n: 2 });
    assert.equal(await withMcpOAuthLock(await org(), id, async () => ({ value: "leaked" }), env), null);
    const plain = await createMcpServer({ organizationId, createdByUserId: userId, name: "Plain", url: "https://plain.example.com/mcp", headersCiphertext: null });
    assert.deepEqual(await withMcpOAuthLock(organizationId, plain.ok ? plain.id : "", async (state) => ({ value: state === null }), env), { value: true });
  });

  it("defaults allowExternalChannels to false and filters external-only enabled servers", async () => {
    const organizationId = await org();
    const internal = await createMcpServer({ organizationId, createdByUserId: userId, name: "Internal MCP", url: "https://internal.example.com/mcp", headersCiphertext: null });
    const external = await createMcpServer({ organizationId, createdByUserId: userId, name: "External MCP", url: "https://external.example.com/mcp", headersCiphertext: null });
    assert.ok(internal.ok && external.ok);

    assert.equal((await readMcpServer(organizationId, internal.id))?.allowExternalChannels, false);
    assert.deepEqual(await listEnabledMcpServers(organizationId, { externalOnly: true }), []);

    assert.deepEqual(await updateMcpServer(organizationId, external.id, { allowExternalChannels: true }), { ok: true, id: external.id });
    assert.deepEqual(
      (await listEnabledMcpServers(organizationId, { externalOnly: true })).map((item) => item.name),
      ["External MCP"],
    );
    assert.deepEqual(
      (await listEnabledMcpServers(organizationId)).map((item) => [item.name, item.allowExternalChannels]),
      [["External MCP", true], ["Internal MCP", false]],
    );

    await updateMcpServer(organizationId, external.id, { enabled: false });
    assert.deepEqual(await listEnabledMcpServers(organizationId, { externalOnly: true }), []);
  });
});


it("requires paired team plugin identifiers and a unique service within each installation", async () => {
  const organizationId = await org();
  const memberId = randomUUID();
  await db.insert(tables.member).values({ id: memberId, organizationId, userId, role: "admin" });
  const input = { organizationId, name: "Orders", url: "https://example.org", enabled: false };
  const binding = { pluginInstallationId: randomUUID(), pluginServerName: "orders" };
  for (const invalid of [{ pluginInstallationId: binding.pluginInstallationId }, { pluginServerName: "orders" },
    { ...binding, pluginServerName: " " }, { ...binding, ownerMemberId: memberId }]) {
    await assert.rejects(db.insert(tables.mcpServer).values({ ...input, ...invalid }).execute(), e => hasDatabaseError(e, "23514"));
  }
  await db.insert(tables.mcpServer).values({ ...input, ...binding });
  await assert.rejects(db.insert(tables.mcpServer).values({ ...input, ...binding, name: "Other" }).execute(), e => hasDatabaseError(e, "23505"));
  await db.insert(tables.mcpServer).values({ ...input, ...binding, name: "Other", pluginInstallationId: randomUUID() });
  await db.insert(tables.mcpServer).values({ ...input, ...binding, organizationId: await org() });
});
