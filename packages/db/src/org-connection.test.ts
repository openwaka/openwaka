import { hasDatabaseError, requireRow } from "./client";
import * as tables from "./schema";

import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { db } from "./client.ts";
import {
  ATTEMPT_TTL_MS,
  connectionAccountStatus,
  confirmedDepartment,
  departmentReader,
  listActiveManagedConnections,
  listConnectionAccounts,
  markConnectionExpired,
  normalizeAccountLabel,
  orgConnectionExternalName,
} from "./connector.ts";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";

const orgIds: string[] = [];
const owner = `user_${randomUUID()}`;

before(async () => {
  await makeTestUser(owner);
});

after(async () => {
  // Deleting a team cascades to its connections.
  await dropTestOrgs(orgIds);
  await dropTestUsers([owner]);
  await db.$client.end();
});

async function org(): Promise<string> {
  const id = await makeTestOrg(`org_${randomUUID().slice(0, 8)}`);
  orgIds.push(id);
  return id;
}

function account(organizationId: string, provider: string, label: string | null, extra: Record<string, unknown> = {}) {
  return db.insert(tables.connection).values({
      organizationId, remoteUserId: typeof extra.ownerMemberId === "string" ? extra.ownerMemberId : organizationId,
      provider,
      accountLabel: label,
      status: "active",
      connectedByUserId: owner,
      connectedAccountId: `ca_${randomUUID().slice(0, 8)}`,
      providerConfigId: `pc_${provider}`,
      remoteProjectId: "proj_waka",
      ...extra,
    }).returning().then(([row]) => requireRow(row));
}

describe("connection accounts", () => {
  it("shares service label uniqueness across scopes, isolates subjects, and retires accounts on member deletion", async () => {
    const organizationId = await org();
    const otherOrg = await org();
    const member = await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId: owner, role: "member" }).returning().then(([row]) => requireRow(row));
    const otherMember = await db
      .insert(tables.member)
      .values({ id: randomUUID(), organizationId: otherOrg, userId: owner, role: "member" })
      .returning()
      .then(([row]) => requireRow(row));
    const team = await account(organizationId, "github", "Main");
    await assert.rejects(() => account(organizationId, "github", "Main", { ownerMemberId: member.id }));
    const personal = await account(organizationId, "github", "Main 2", { ownerMemberId: member.id });
    await assert.rejects(() => account(organizationId, "github", "Main 2", { ownerMemberId: member.id }));
    await assert.rejects(() => account(organizationId, "github", "Other", { ownerMemberId: otherMember.id }));
    assert.deepEqual((await listConnectionAccounts(organizationId)).map((row) => row.id), [team.id]);
    const own = await listConnectionAccounts(organizationId, undefined, owner);
    assert.equal(own.find((row) => row.id === personal.id)?.subjectId, member.id);
    assert.equal(own.find((row) => row.id === team.id)?.subjectId, organizationId);
    await db.delete(tables.member).where(eq(tables.member.id, member.id)).returning().then(([row]) => requireRow(row));
    assert.equal(await db.$count(tables.connection, eq(tables.connection.id, personal.id)), 0);
    const queued = await db.query.connectorRevocation.findFirst({ where: { connectedAccountId: personal.connectedAccountId! } }).then(requireRow);
    assert.equal(queued.userId, member.id);
    await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId: owner, role: "member" });
    assert.deepEqual((await listConnectionAccounts(organizationId, undefined, owner)).map((row) => row.id), [team.id]);
  });

  it("limits a grant to one row per member and to the account's own team, and derives the access from it", async () => {
    const organizationId = await org(), otherOrg = await org();
    const mate = await makeTestUser(), outsider = await makeTestUser();
    const join = (orgId: string, userId: string) => db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId, role: "admin" }).returning().then(([row]) => requireRow(row));
    try {
      const [mine, teammate, stranger] = [await join(organizationId, owner), await join(organizationId, mate), await join(otherOrg, outsider)];
      const row = await account(organizationId, "github", "Mine", { ownerMemberId: mine.id });
      const grant = (orgId: string, memberId: string) => db.insert(tables.connectionMemberAccess).values({ connectionId: row.id, organizationId: orgId, memberId });
      await assert.rejects(() => grant(otherOrg, stranger.id), "the account belongs to another team");
      const seen = async (userId: string) => (await listConnectionAccounts(organizationId, undefined, userId)).map(({ accessScope, isOwner, sharedBy }) => [accessScope, isOwner, sharedBy !== null]);
      assert.deepEqual([await seen(owner), await seen(mate)], [[["personal", true, false]], []]);
      await grant(organizationId, teammate.id);
      await assert.rejects(() => grant(organizationId, teammate.id));
      assert.deepEqual([await seen(owner), await seen(mate)], [[["shared", true, false]], [["shared", false, true]]]);
      assert.deepEqual(await listConnectionAccounts(organizationId), [], "team tasks and shared rooms have no member to match");
      await db.delete(tables.connection).where(eq(tables.connection.id, row.id));
      assert.equal(await db.$count(tables.connectionMemberAccess, eq(tables.connectionMemberAccess.connectionId, row.id)), 0);
    } finally {
      await dropTestUsers([mate, outsider]);
    }
  });
  it("shows a department's account only where a caller asks for it, by the member's confirmed department at that moment", async () => {
    const organizationId = await org(), otherOrg = await org();
    const mate = await makeTestUser(), outsider = await makeTestUser();
    const join = (orgId: string, userId: string, department: string | null, role = "member") =>
      db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId, role, department, confirmedDepartment: department }).returning().then(([row]) => requireRow(row));
    try {
      const mine = await join(organizationId, owner, "finance"), teammate = await join(organizationId, mate, "finance", "admin");
      await join(otherOrg, outsider, "finance");
      const row = await account(organizationId, "github", "Mine", { ownerMemberId: mine.id, department: "finance" });
      const seen = async (userId: string | null, orgId = organizationId) =>
        (await listConnectionAccounts(orgId, undefined, userId, undefined, { department: true })).map((item) => [item.accessScope, item.isOwner, departmentReader(item)]);
      assert.deepEqual(await seen(mate), [["department", false, true]]);
      assert.deepEqual(await seen(owner), [["department", true, false]]);
      assert.deepEqual([await seen(null), await seen(outsider), await seen(outsider, otherOrg)], [[], [], []]);
      // A place that was not taught about departments shows the account to its owner alone.
      assert.deepEqual(await listConnectionAccounts(organizationId, undefined, mate), []);
      assert.deepEqual(await listConnectionAccounts(organizationId, undefined, mate, row.id), []);
      assert.deepEqual(await listConnectionAccounts(organizationId), []);
      assert.deepEqual((await listConnectionAccounts(organizationId, undefined, owner)).map((item) => item.id), [row.id]);

      const move = (department: string | null, confirmed = department) =>
        db.update(tables.member).set({ department, confirmedDepartment: confirmed }).where(eq(tables.member.id, teammate.id));
      for (const department of ["sales", null, "other", ""]) {
        await move(department);
        assert.deepEqual(await seen(mate), [], String(department));
      }
      // The chosen department opens nothing until exactly that one is confirmed, for an admin too, and neither does one confirmed earlier.
      for (const [department, confirmed] of [["finance", null], ["finance", "sales"], ["finance", ""], ["sales", "finance"], [null, "finance"], ["other", "finance"]] as const) {
        await move(department, confirmed);
        assert.deepEqual([await seen(mate), confirmedDepartment({ department, confirmedDepartment: confirmed })], [[], null], `${department} ${confirmed}`);
      }
      await move("finance");
      assert.equal((await seen(mate)).length, 1);
      assert.deepEqual([confirmedDepartment({ department: "finance", confirmedDepartment: "finance" }), confirmedDepartment({ department: "other", confirmedDepartment: "other" }), confirmedDepartment(undefined)], ["finance", null, null]);
      // The owner keeps their own account while they wait for an admin themselves.
      await db.update(tables.member).set({ confirmedDepartment: null }).where(eq(tables.member.id, mine.id));
      assert.deepEqual([await seen(owner), (await seen(mate)).length], [[["department", true, false]], 1]);
      // "Other" is no department to share with, even if a row says so.
      await db.update(tables.connection).set({ department: "other" }).where(eq(tables.connection.id, row.id));
      await move("other");
      assert.deepEqual(await seen(mate), []);

      // A grant that was left behind gives nothing while the account is a department's.
      await db.insert(tables.connectionMemberAccess).values({ connectionId: row.id, organizationId, memberId: teammate.id });
      assert.deepEqual([await seen(mate), await listConnectionAccounts(organizationId, undefined, mate)], [[], []]);
      // It can never be a team account at the same time.
      await assert.rejects(() => db.update(tables.connection).set({ ownerMemberId: null }).where(eq(tables.connection.id, row.id)));
      await assert.rejects(() => account(organizationId, "github", "Team", { department: "finance" }));
      await db.delete(tables.member).where(eq(tables.member.id, mine.id));
      assert.equal(await db.$count(tables.connection, eq(tables.connection.id, row.id)), 0);
    } finally {
      await dropTestUsers([mate, outsider]);
    }
  });
  it("changes local access while keeping a fixed subject even after the original member leaves", async () => {
    const organizationId = await org();
    const otherOrg = await org();
    const member = await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId: owner, role: "admin" }).returning().then(([row]) => requireRow(row));
    const outsider = await db
      .insert(tables.member)
      .values({ id: randomUUID(), organizationId: otherOrg, userId: owner, role: "admin" })
      .returning()
      .then(([row]) => requireRow(row));
    const row = await account(organizationId, "github", "Scoped", { ownerMemberId: member.id });
    await assert.rejects(() => db
      .update(tables.connection)
      .set({ remoteUserId: organizationId })
      .where(eq(tables.connection.id, row.id))
      .returning()
      .then(([row]) => requireRow(row)));
    await assert.rejects(() => db.update(tables.connection).set({ ownerMemberId: outsider.id }).where(eq(tables.connection.id, row.id)).returning().then(([row]) => requireRow(row)));
    await assert.rejects(() => db
      .update(tables.connection)
      .set({ ownerMemberId: null, organizationId: otherOrg })
      .where(eq(tables.connection.id, row.id))
      .returning()
      .then(([row]) => requireRow(row)));
    await db.update(tables.connection).set({ ownerMemberId: null }).where(eq(tables.connection.id, row.id)).returning().then(([row]) => requireRow(row));
    assert.equal(await db.$count(tables.connectorRevocation, eq(tables.connectorRevocation.connectedAccountId, row.connectedAccountId!)), 0);
    await db.delete(tables.member).where(eq(tables.member.id, member.id)).returning().then(([row]) => requireRow(row));
    const shared = await listConnectionAccounts(organizationId);
    assert.equal(shared[0]?.subjectId, member.id);
    assert.equal(shared[0]?.status, "active");
    await db.delete(tables.connection).where(eq(tables.connection.id, row.id)).returning().then(([row]) => requireRow(row));
    const queued = await db.query.connectorRevocation.findFirst({ where: { connectedAccountId: row.connectedAccountId! } }).then(requireRow);
    assert.equal(queued.userId, member.id);
  });
  it("names the connection waka_{orgId}_{provider} without storing it", () => {
    assert.equal(orgConnectionExternalName("org_1", "github"), "waka_org_1_github");
  });

  it("normalizes account labels", () => {
    assert.equal(normalizeAccountLabel("  US   store "), "US store");
    assert.equal(normalizeAccountLabel(""), null);
    assert.equal(normalizeAccountLabel("   "), null);
    assert.equal(normalizeAccountLabel("a\u0007b"), null);
    assert.equal(normalizeAccountLabel("店".repeat(40)), "店".repeat(40));
    assert.equal(normalizeAccountLabel("店".repeat(41)), null);
    assert.equal(normalizeAccountLabel(42), null);
  });

  it("allows several accounts per service, unique by label within a team only", async () => {
    const left = await org();
    const right = await org();
    await account(left, "shopee", "US store");
    await account(left, "shopee", "EU store");
    await account(left, "github", "US store");
    // Another team can reuse the same account name.
    await account(right, "shopee", "US store");
    // A team can have multiple unnamed authorization attempts for new accounts.
    await db.insert(tables.connection).values({ organizationId: left, remoteUserId: left, provider: "shopee", status: "pending" });
    await db.insert(tables.connection).values({ organizationId: left, remoteUserId: left, provider: "shopee", status: "pending" });
    await assert.rejects(
      () => account(left, "shopee", "US store"),
      (error: unknown) => hasDatabaseError(error, "23505"),
    );
    const labels = (await listConnectionAccounts(left, "shopee")).map((row) => row.label);
    assert.deepEqual(labels.sort(), ["EU store", "US store"]);
  });

  it("orders accounts by provider, creation time, then id when timestamps tie", async () => {
    const organizationId = await org();
    const createdAt = new Date("2026-11-06T00:00:00.000Z");
    const earlier = new Date(createdAt.getTime() - 1);
    await account(organizationId, "shopee", "EU store", { id: `${organizationId}-2`, createdAt });
    await account(organizationId, "shopee", "US store", { id: `${organizationId}-1`, createdAt });
    await account(organizationId, "shopee", "First store", { id: `${organizationId}-3`, createdAt: earlier });
    await account(organizationId, "github", "Code", { createdAt });
    assert.deepEqual(
      (await listConnectionAccounts(organizationId)).map((row) => row.label),
      ["Code", "First store", "US store", "EU store"],
    );
  });
});

describe("listActiveManagedConnections", () => {
  it("returns labeled active SaaS rows and skips attempts, expired and incomplete rows", async () => {
    const organizationId = await org();
    const us = await account(organizationId, "shopee", "US store");
    const eu = await account(organizationId, "shopee", "EU store");
    await account(organizationId, "shopee", "Old store", { status: "expired" });
    await account(organizationId, "github", "octocat", { providerConfigId: null });
    await db
      .insert(tables.connection)
      .values({
        organizationId,
        remoteUserId: organizationId,
        provider: "slack",
        status: "pending",
        connectedAccountId: "ca_slack",
        providerConfigId: "pc",
        remoteProjectId: "p",
      });
    const found = await listActiveManagedConnections(organizationId);
    assert.deepEqual(
      found.map((row) => [row.id, row.label, row.connectedAccountId]).sort(),
      [
        [us.id, "US store", us.connectedAccountId],
        [eu.id, "EU store", eu.connectedAccountId],
      ].sort(),
    );
    const all = await listConnectionAccounts(organizationId);
    assert.deepEqual(
      all.map((row) => `${row.provider}:${row.label}:${row.status}`).sort(),
      ["github:octocat:expired", "shopee:EU store:active", "shopee:Old store:expired", "shopee:US store:active"],
    );
  });
});

describe("connectionAccountStatus", () => {
  const now = new Date("2026-11-09T12:00:00.000Z");
  const row = (extra: Partial<Parameters<typeof connectionAccountStatus>[0]> = {}) => ({
    status: "active",
    accountLabel: "US store",
    connectedAccountId: "ca_us",
    providerConfigId: "pc_shopee",
    remoteProjectId: "proj_waka",
    updatedAt: now,
    ...extra,
  });
  // What claimAttempt leaves while a reconnect runs: pending, label kept, SaaS fields cleared.
  const reconnect = { status: "pending", connectedAccountId: null, providerConfigId: null, remoteProjectId: null };
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it("is active only with all three SaaS fields", () => {
    assert.equal(connectionAccountStatus(row(), now), "active");
    for (const missing of ["connectedAccountId", "providerConfigId", "remoteProjectId"] as const) {
      assert.equal(connectionAccountStatus(row({ [missing]: null }), now), "expired", missing);
    }
  });

  it("keeps expired rows expired", () => {
    assert.equal(connectionAccountStatus(row({ status: "expired" }), now), "expired");
  });

  it("reports a fresh reconnect as reconnecting, up to the attempt TTL", () => {
    assert.equal(connectionAccountStatus(row(reconnect), now), "reconnecting");
    assert.equal(connectionAccountStatus(row({ ...reconnect, updatedAt: ago(ATTEMPT_TTL_MS) }), now), "reconnecting");
  });

  it("reports a reconnect older than the attempt TTL as expired", () => {
    assert.equal(connectionAccountStatus(row({ ...reconnect, updatedAt: ago(ATTEMPT_TTL_MS + 1) }), now), "expired");
  });

  it("never reports a new-account attempt (no label) as reconnecting", () => {
    assert.equal(connectionAccountStatus(row({ ...reconnect, accountLabel: null }), now), "expired");
  });

  it("is what listConnectionAccounts returns, so the agent sees a stale reconnect as expired without a web read", async () => {
    const organizationId = await org();
    await account(organizationId, "github", "Live", reconnect);
    await account(organizationId, "github", "Abandoned", { ...reconnect, updatedAt: new Date(Date.now() - ATTEMPT_TTL_MS - 60_000) });
    assert.deepEqual(
      (await listConnectionAccounts(organizationId)).map((item) => [item.label, item.status]).sort(),
      [["Abandoned", "expired"], ["Live", "reconnecting"]],
    );
    assert.deepEqual(await listActiveManagedConnections(organizationId), []);
  });
});

describe("markConnectionExpired", () => {
  it("only expires the active row that still holds the same remote account", async () => {
    const organizationId = await org();
    const row = await account(organizationId, "shopee", "US store");
    assert.equal(await markConnectionExpired({ id: row.id, connectedAccountId: "ca_other" }), false);
    assert.equal((await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow)).status, "active");
    assert.equal(await markConnectionExpired({ id: row.id, connectedAccountId: row.connectedAccountId! }), true);
    assert.equal((await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow)).status, "expired");
    assert.equal(await markConnectionExpired({ id: row.id, connectedAccountId: row.connectedAccountId! }), false);
  });
});

describe("allowExternalChannels", () => {
  it("defaults to false, surfaces team opt-in in listConnectionAccounts, and refuses personal rows at the DB constraint", async () => {
    const organizationId = await org();
    const member = await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId: owner, role: "admin" }).returning().then(([row]) => requireRow(row));
    const teamRow = await account(organizationId, "shopify", "Partner Store");
    const personalRow = await account(organizationId, "gmail", "My Gmail", { ownerMemberId: member.id, remoteUserId: member.id });

    const initial = await listConnectionAccounts(organizationId, undefined, owner);
    assert.deepEqual(
      initial.map((item) => [item.label, item.scope, item.allowExternalChannels]),
      [["My Gmail", "personal", false], ["Partner Store", "team", false]],
    );

    await db.update(tables.connection).set({ allowExternalChannels: true }).where(eq(tables.connection.id, teamRow.id));
    const afterOptIn = await listConnectionAccounts(organizationId, undefined, owner);
    assert.equal(afterOptIn.find((item) => item.id === teamRow.id)?.allowExternalChannels, true);

    await assert.rejects(
      () => db.update(tables.connection).set({ allowExternalChannels: true }).where(eq(tables.connection.id, personalRow.id)),
      (err) => hasDatabaseError(err, "23514"),
    );
  });
});
