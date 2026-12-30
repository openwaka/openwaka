import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, deleteUserDatabaseRecords, ensureStarterCredits, starterClaimHashes, tables, transaction } from "@waka/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getAuth } from "./auth";
import { canCreateTeam } from "./team-limit";
import { grantEarlyAccess, pruneEarlyAccessApplications, unusedEarlyAccessApproval } from "./early-access";
import { firstTeamCreator } from "../analytics/dub";
import { earlyAccessWelcome, maskedApprovalEmail } from "../early-access-welcome";
import { mintSignInCode } from "./sign-in-code";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSignInCodeEmailLimiterForTests, signInCodeEmailKey } from "./sign-in-code-limit";
import { CLICK_COOKIES, consentedClick } from "../analytics/ad-click";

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

test("approval code requests share the recipient's limits and retain signup attribution without approval content", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2020-01-01T00:00:00Z", WAKA_GOOGLE_ADS_ATTRIBUTION: "1", NEXT_PUBLIC_META_PIXEL_ID: "123456789" });
  const email = `${randomUUID()}@example.test`, token = randomBytes(32).toString("base64url");
  await db.insert(tables.earlyAccessApplication).values({ email, company: "Example", role: "operations", companySize: "2-10",
    companyKind: "agency", chatApps: [], tools: [], firstTask: "Private task", locale: "en", sourcePage: "direct", status: "approved",
    reviewedAt: new Date(), tokenHash: createHash("sha256").update(token).digest("hex") });
  t.after(async () => { await db.delete(tables.earlyAccessApplication).where(eq(tables.earlyAccessApplication.email, email)); });
  const keys: string[] = [];
  setSignInCodeEmailLimiterForTests(async key => { keys.push(key); return { limited: keys.length > 2 }; });
  t.after(() => setSignInCodeEmailLimiterForTests(null));
  const request = (path: string, body: object, approval = true) => (getAuth()).then(auth => auth.handler(new Request(`http://localhost:3000/api/auth${path}`, {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", ...(approval ? { "x-waka-approval-token": token } : {}) }, body: JSON.stringify(body),
  })));
  for (const [address, approval, status] of [[maskedApprovalEmail(email), true, 200], ["different@example.test", true, 200], [email, false, 429]] as const) {
    assert.equal((await request("/email-otp/send-verification-otp", { email: address, type: "sign-in" }, approval)).status, status);
  }
  assert.deepEqual(keys, Array(3).fill(signInCodeEmailKey(email, process.env.BETTER_AUTH_SECRET!)));
  const code = await mintSignInCode(email);
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.equal((await request("/sign-in/email-otp", { email: `wrong-${attempt}@example.test`, otp: code === "111111" ? "222222" : "111111" })).status, 400);
  }
  assert.equal((await request("/sign-in/email-otp", { email: maskedApprovalEmail(email), otp: code })).status, 403);
  const product = captureProductEvents(t);
  const result = await (await getAuth()).handler(new Request("http://localhost:3000/api/auth/sign-in/email-otp", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-waka-approval-token": token,
      cookie: `${CLICK_COOKIES.google}=${consentedClick({ key: "gclid", id: "approval-click" }, Date.now() - 1000)}` },
    body: JSON.stringify({ email: maskedApprovalEmail(email), otp: await mintSignInCode(email) }),
  }));
  assert.equal(result.status, 200);
  users.push((await result.json()).user.id);
  const events = [await product.next(), await product.next()];
  const signup = events.find(event => event.event === "waka_signed_up")!;
  assert.deepEqual(signup.properties.$set, { email });
  assert.equal(signup.properties.gclid, "approval-click");
  assert.ok(result.headers.getSetCookie().some(cookie => cookie.startsWith("waka_meta_reg=")));
  for (const value of [token, "Private task", "Example"]) assert.ok(!JSON.stringify([events, result.headers.getSetCookie()]).includes(value));
  await product.none();
});

test("approval activation is read-only until verified creation, serializes tabs, and preserves failed claims", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "" });
  const id = await person({ approved: true });
  const token = randomBytes(32).toString("base64url");
  const email = `${id}@example.test`;
  await db.update(tables.earlyAccessApplication).set({ tokenHash: createHash("sha256").update(token).digest("hex") }).where(eq(tables.earlyAccessApplication.email, email));
  const before = await db.query.earlyAccessApplication.findFirst({ where: { email } });
  assert.equal(maskedApprovalEmail("dan@northshore.com"), "d•••@northshore.com");
  assert.equal(await earlyAccessWelcome("bad"), null);
  assert.equal(await earlyAccessWelcome(randomBytes(32).toString("base64url")), null);
  assert.equal((await earlyAccessWelcome(token))?.expired, false);
  assert.deepEqual(await db.query.earlyAccessApplication.findFirst({ where: { email } }), before);
  assert.equal(await db.$count(tables.member, eq(tables.member.userId, id)), 0);
  const cookies = new Map<string, string>();
  const activate = async (userId = id, confirmed = false, name = "Example") => {
    if (!cookies.has(userId)) {
      const address = `${userId}@example.test`;
      const signedIn = await (await getAuth()).handler(new Request("http://localhost:3000/api/auth/sign-in/email-otp", {
        method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000",
          ...(userId === id ? { "x-waka-approval-token": token } : {}) },
        body: JSON.stringify({ email: userId === id ? maskedApprovalEmail(address) : address, otp: await mintSignInCode(address) }),
      }));
      assert.equal(signedIn.status, 200, await signedIn.text());
      cookies.set(userId, signedIn.headers.getSetCookie().map(value => value.split(";")[0]).join("; "));
    }
    const result = await (await getAuth()).api.createOrganization({
      body: { name, slug: randomUUID() },
      headers: new Headers({ cookie: cookies.get(userId)!, "x-waka-approval-token": token, ...(confirmed ? { "x-waka-approval-new-team": "confirmed" } : {}) }),
    });
    teams.push(result.id);
    return result.id;
  };
  const other = await person({ approved: true });
  await assert.rejects(activate(other), /another account/);
  // Establish the applicant's session before expiring the approval.
  const signIn = await (await getAuth()).handler(new Request("http://localhost:3000/api/auth/sign-in/email-otp", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-waka-approval-token": token },
    body: JSON.stringify({ email: maskedApprovalEmail(email), otp: await mintSignInCode(email) }),
  }));
  assert.equal(signIn.status, 200, await signIn.text());
  cookies.set(id, signIn.headers.getSetCookie().map(value => value.split(";")[0]).join("; "));
  await db.update(tables.earlyAccessApplication).set({ reviewedAt: new Date(Date.now() - 365 * 86_400_000) }).where(eq(tables.earlyAccessApplication.email, email));
  assert.equal((await earlyAccessWelcome(token))?.expired, true);
  await assert.rejects(activate(), /expired/);
  await db.update(tables.earlyAccessApplication).set({ reviewedAt: new Date() }).where(eq(tables.earlyAccessApplication.email, email));
  // Existing membership never silently becomes another team.
  const existing = await create(other);
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: existing, userId: id, role: "member" });
  await assert.rejects(activate(), /Choose whether/);
  await assert.rejects(activate(id, true, "x".repeat(65)));
  assert.equal((await earlyAccessWelcome(token))?.claimedAt, null);
  const outcomes = await Promise.allSettled([activate(id, true), activate(id, true)]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  const claimed = await earlyAccessWelcome(token);
  assert.ok(claimed?.claimedAt);
  assert.equal(claimed.claimedUserId, id);
  assert.equal(await db.$count(tables.member, eq(tables.member.userId, id)), 2);
  const grants = await db.query.creditGrant.findMany({ where: { organizationId: claimed.organizationId! } });
  assert.equal(grants.length, 1);
  assert.equal(grants[0].amountMicros, BigInt(200_000_000));
});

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

test("accounts from before sign-up closed create teams without an application, and approved ones keep their credits", async t => {
  // `person` registers on 2030-01-02: after applications started, before sign-up closed.
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_EARLY_ACCESS_OPEN: "",
    WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_EARLY_ACCESS_GATE_SINCE: "2030-01-03T00:00:00Z" });
  const credits = (id: string) => db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, id), eq(tables.creditGrant.source, "early_access")));
  const between = await person();
  assert.equal(await canCreateTeam(between), true);
  assert.equal(await credits(await create(between)), 0);
  assert.equal(await credits(await create(await person({ approved: true }))), 1);

  // The last moment before the gate, the gate itself and the first moment after it.
  for (const [createdAt, free] of [["2030-01-02T23:59:59.999Z", true], ["2030-01-03T00:00:00.000Z", false], ["2030-01-03T00:00:00.001Z", false]] as const) {
    const id = await person();
    await db.update(tables.user).set({ createdAt: new Date(createdAt) }).where(eq(tables.user.id, id));
    assert.equal(await canCreateTeam(id), free, createdAt);
    if (free) assert.equal(await credits(await create(id)), 0);
    else await assert.rejects(create(id), /Apply for early access/);
  }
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
