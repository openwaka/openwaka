import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, deleteUserDatabaseRecords, ensureStarterCredits, starterClaimHashes, tables, transaction } from "@waka/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getAuth } from "./auth";
import { canCreateTeam } from "./team-limit";
import { grantEarlyAccess, pruneEarlyAccessApplications, unusedEarlyAccessApproval } from "./early-access";
import { firstTeamCreator } from "../analytics/dub";

process.env.BETTER_AUTH_SECRET = "early-access-local-test-secret-at-least-32";
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.WAKA_MULTI_TEAM = "1";
const users: string[] = [];
const teams: string[] = [];

after(async () => {
  if (teams.length) await db.delete(tables.organization).where(inArray(tables.organization.id, teams));
  if (users.length) {
    await db.delete(tables.earlyAccessApplication).where(inArray(tables.earlyAccessApplication.email, users.map(id => `${id}@example.test`)));
    await db.delete(tables.user).where(inArray(tables.user.id, users));
  }
  await db.$client.end();
});

async function person(options: { old?: boolean; verified?: boolean; approved?: boolean } = {}) {
  const id = randomUUID();
  users.push(id);
  await db.insert(tables.user).values({ id, name: "Applicant", email: `${id}@example.test`,
    emailVerified: options.verified ?? true, createdAt: new Date(options.old ? "2020-01-01" : "2030-01-02") });
  if (options.approved) await db.insert(tables.earlyAccessApplication).values({
    email: `${id}@example.test`, company: "Example", role: "operations", companySize: "2-10",
    companyKind: "agency", chatApps: ["slack"], tools: ["notion"], firstTask: "Prepare a report",
    locale: "en", sourcePage: "direct", status: "approved", reviewedAt: new Date(),
  });
  return id;
}

async function create(userId: string) {
  const result = await (await getAuth()).api.createOrganization({ body: { userId, name: "Example", slug: randomUUID() } });
  teams.push(result.id);
  return result.id;
}

test("early access admission and atomic first-team credits", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_EARLY_ACCESS_SINCE: "", WAKA_EARLY_ACCESS_OPEN: "" });
  const ordinary = await person();
  assert.equal(await canCreateTeam(ordinary), true);
  process.env.WAKA_EARLY_ACCESS_SINCE = "2030-01-01T00:00:00Z";
  assert.equal(await canCreateTeam(ordinary), false);
  await assert.rejects(create(ordinary), /Apply for early access/);
  const unverified = await person({ approved: true, verified: false });
  assert.equal(await canCreateTeam(unverified), false);
  const old = await person({ old: true, approved: true });
  assert.equal(await canCreateTeam(old), true);
  const oldTeam = await create(old);
  assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, oldTeam), eq(tables.creditGrant.source, "early_access"))), 0);

  const approved = await person({ approved: true });
  // Previews remain readable while a creation transaction owns the application row.
  await transaction(async owner => {
    await owner.select().from(tables.earlyAccessApplication).where(eq(tables.earlyAccessApplication.email, `${approved}@example.test`)).for("update");
    await transaction(async preview => {
      await preview.execute(sql`SET LOCAL statement_timeout = '1000ms'`);
      assert.equal(await canCreateTeam(approved, preview), true);
      const user = (await preview.query.user.findFirst({ where: { id: approved } }))!;
      assert.ok(await unusedEarlyAccessApproval(preview, user));
    });
  });
  const pair = await Promise.all([create(approved), create(approved)]);
  const grants = await db.select().from(tables.creditGrant).where(inArray(tables.creditGrant.organizationId, pair));
  assert.equal(grants.length, 1);
  assert.equal(grants[0].source, "early_access");
  assert.equal(grants[0].amountMicros, BigInt(200_000_000));
  assert.equal(grants[0].expiresAt, null);
  for (const id of pair) {
    await ensureStarterCredits(id);
    assert.equal((await db.query.organization.findFirst({ where: { id } }))?.starterCreditsEligible, false);
  }
  assert.equal(await db.$count(tables.creditGrant, inArray(tables.creditGrant.organizationId, pair)), 1);
  const [application] = await db.select().from(tables.earlyAccessApplication).where(eq(tables.earlyAccessApplication.email, `${approved}@example.test`));
  assert.equal(application.claimedUserId, approved);
  assert.equal(application.organizationId, grants[0].organizationId);
  assert.ok(application.claimedAt);
  assert.equal(await canCreateTeam(approved), true);
  assert.equal(await firstTeamCreator(db, grants[0].organizationId), approved);

  process.env.WAKA_EARLY_ACCESS_OPEN = "1";
  assert.equal(await canCreateTeam(ordinary), true);
  const waiting = await person({ approved: true });
  const openTeam = await create(waiting);
  assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, openTeam), eq(tables.creditGrant.source, "early_access"))), 1);
});

test("expiry is enforced without cleanup, used approvals retain access, and retention uses the correct clock", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "" });
  for (const days of [364, 365, 366]) {
    const id = await person({ approved: true });
    await db.update(tables.earlyAccessApplication).set({ reviewedAt: new Date(Date.now() - days * 86_400_000) })
      .where(eq(tables.earlyAccessApplication.email, `${id}@example.test`));
    assert.equal(await canCreateTeam(id), days < 365);
    const user = (await db.query.user.findFirst({ where: { id } }))!;
    assert.equal(!!await unusedEarlyAccessApproval(db, user), days < 365);
    if (days >= 365) await assert.rejects(create(id), /Apply for early access/);
  }
  const used = await person({ approved: true });
  const first = await create(used);
  await db.update(tables.earlyAccessApplication).set({ reviewedAt: new Date(Date.now() - 366 * 86_400_000) })
    .where(eq(tables.earlyAccessApplication.email, `${used}@example.test`));
  assert.equal(await canCreateTeam(used), true);
  const second = await create(used);
  assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, second)), 0);
  assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, first)), 1);

  const retained: Array<{ id: string; keep: boolean }> = [];
  for (const status of ["pending", "declined", "approved"] as const) {
    for (const days of status === "approved" ? [364, 365, 366] : [89, 90, 91]) {
      const id = await person({ approved: true });
      const when = new Date(Date.now() - days * 86_400_000);
      await db.update(tables.earlyAccessApplication).set({ status, createdAt: when, reviewedAt: when })
        .where(eq(tables.earlyAccessApplication.email, `${id}@example.test`));
      retained.push({ id, keep: days < (status === "approved" ? 365 : 90) });
      assert.equal(await canCreateTeam(id), status === "approved" && days < 365);
    }
  }
  await pruneEarlyAccessApplications();
  for (const { id, keep } of retained) {
    assert.equal(!!await db.query.earlyAccessApplication.findFirst({ where: { email: `${id}@example.test` } }), keep);
  }
  assert.ok(await db.query.earlyAccessApplication.findFirst({ where: { email: `${used}@example.test` } }));
});

test("rollback preserves the approval, previous claims do not block it, and deletion removes personal applications", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "" });
  const id = await person({ approved: true });
  const email = `${id}@example.test`;
  const application = (await db.query.earlyAccessApplication.findFirst({ where: { email } }))!;
  const teamId = randomUUID();
  await assert.rejects(transaction(async tx => {
    await tx.insert(tables.organization).values({ id: teamId, name: "Rollback", slug: teamId, createdAt: new Date(), starterCreditsEligible: false });
    assert.equal(await grantEarlyAccess(tx, id, teamId, application.id), true);
    throw new Error("Roll back creation");
  }), /Roll back creation/);
  assert.equal(await db.$count(tables.organization, eq(tables.organization.id, teamId)), 0);
  assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, teamId)), 0);
  assert.equal((await db.query.earlyAccessApplication.findFirst({ where: { id: application.id } }))?.claimedAt, null);
  const { primaryHashes } = starterClaimHashes({ email, emailVerified: true, accounts: [] });
  await db.insert(tables.starterCreditClaim).values(primaryHashes.map(identityHash => ({ identityHash }))).onConflictDoNothing();
  const team = await create(id);
  assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, team), eq(tables.creditGrant.source, "early_access"))), 1);
  await db.delete(tables.organization).where(eq(tables.organization.id, team));
  const claimed = (await db.query.earlyAccessApplication.findFirst({ where: { id: application.id } }))!;
  assert.ok(claimed.claimedAt);
  assert.equal(claimed.organizationId, null);
  await db.update(tables.user).set({ email: `${id}-changed@example.test` }).where(eq(tables.user.id, id));
  await deleteUserDatabaseRecords({ userId: id, email: `${id}-changed@example.test`, keptMemberships: [], waUserIds: [] });
  assert.equal(await db.$count(tables.earlyAccessApplication, eq(tables.earlyAccessApplication.id, application.id)), 0);
  const pending = await person({ approved: true });
  await db.update(tables.earlyAccessApplication).set({ status: "pending" }).where(eq(tables.earlyAccessApplication.email, `${pending}@example.test`));
  await deleteUserDatabaseRecords({ userId: pending, email: `${pending}@example.test`, keptMemberships: [], waUserIds: [] });
  assert.equal(await db.$count(tables.earlyAccessApplication, eq(tables.earlyAccessApplication.email, `${pending}@example.test`)), 0);
});
