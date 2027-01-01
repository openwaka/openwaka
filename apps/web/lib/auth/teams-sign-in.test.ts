import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test, type TestContext } from "node:test";
import { db, ensureChat, requireRow, sealChannelSecret, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import { SignJWT } from "jose";
import type { TeamsHandle } from "eve/channels/teams";

import { GET as openTeamsFile } from "../../app/api/teams/files/[ticket]/route";
import { admitTeamsMessage, directoryEmail } from "../../agent/lib/teams-member";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { workspaceBlobStore } from "../api/blob-runtime";
import { getAuth, resetAuthForTests } from "./auth";
import { socialProviders } from "./social-providers";
import { canCreateTeam } from "./team-limit";
import { teamsIdentityFrom } from "./teams-sign-in";

const base = "https://app.example.test";
const authority = "https://login.microsoftonline.com";
const consumers = "9188040d-6c67-4c5b-b112-36a304b66dad";
const saved = { ...process.env };
const appId = randomUUID();
const serviceUrl = "https://smba.trafficmanager.net/emea/";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const forged = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "shared", issuer: authority + "/{tenantid}/v2.0" };
const teamIds = new Set<string>();
const userIds = new Set<string>();
const emails = new Set<string>();
let blobs = "";

function newEmail(label: string) {
  const email = `${label}-${randomUUID()}@example.test`;
  emails.add(email);
  return email;
}

async function addUser(email = newEmail("user"), emailVerified = true) {
  const id = randomUUID();
  await db.insert(tables.user).values({ id, name: "Existing", email, emailVerified });
  userIds.add(id);
  return id;
}

async function addMember(organizationId: string, userId: string, role = "member") {
  const id = randomUUID();
  await db.insert(tables.member).values({ id, organizationId, userId, role });
  return id;
}

/** A team with one admin, linked to its own Microsoft organization. */
async function addTeam({ allowAutoJoin = true, enabled = true } = {}) {
  const adminId = await addUser();
  const id = randomUUID();
  const tenant = randomUUID();
  const connectionId = randomUUID();
  await db.insert(tables.organization).values({ id, name: "Linked team", slug: id });
  teamIds.add(id);
  await addMember(id, adminId, "admin");
  await db.insert(tables.teamsConnection).values({
    id: connectionId, organizationId: id, teamsTenantId: tenant, createdById: adminId, allowAutoJoin, botId: "bot", serviceUrl,
  });
  process.env.WAKA_FLAG_TEAMS_CHANNEL = enabled ? id : "";
  return { id, adminId, tenant, connectionId };
}

type Claims = Record<string, unknown> & { tid: string; oid: string };

/** The claims of an ordinary employee whose email domain Microsoft verified. */
function employee(tenant: string, overrides: Record<string, unknown> = {}): Claims {
  const email = newEmail("employee");
  return { tid: tenant, oid: randomUUID(), iss: `${authority}/${tenant}/v2.0`, aud: appId, ver: "2.0", sub: randomUUID(),
    name: "Erin Employee", email, preferred_username: email, acct: 0, xms_edov: true, ...overrides };
}

const teamsOnlyEmail = ({ tid, oid }: Claims) => directoryEmail(tid, oid);

/** The account and membership a first Teams message creates. */
async function addTeamsOnly(organizationId: string, person: Claims) {
  const userId = await addUser(teamsOnlyEmail(person), false);
  return { userId, memberId: await addMember(organizationId, userId) };
}

/** The cookies a browser keeps, without the ones this response clears. */
const cookies = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]!).filter((pair) => !pair.endsWith("=")).join("; ");

/** Go to Microsoft from this endpoint and come back with these claims. A signed-in browser sends its cookie. */
async function visitMicrosoft(t: TestContext, claims: Claims, path: "sign-in/social" | "link-social", page: string, cookie = "", key = privateKey) {
  let requestedTenant = "";
  const outer = globalThis.fetch;
  const mock = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === "https://posthog.test") return outer(input, init);
    assert.equal(url.origin, authority);
    if (url.pathname === "/common/discovery/v2.0/keys") return Response.json({ keys: [jwk] });
    assert.equal(url.pathname, `/${requestedTenant}/oauth2/v2.0/token`);
    const form = new URLSearchParams(await request.text());
    assert.ok(form.get("code_verifier"));
    assert.equal(form.get("client_id"), appId);
    return Response.json({ token_type: "Bearer", access_token: "unused", expires_in: 3600,
      id_token: await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "shared" }).setIssuedAt().setExpirationTime("5m").sign(key) });
  });
  try {
    const auth = await getAuth();
    const started = await auth.handler(new Request(`${base}/api/auth/${path}`, {
      method: "POST", headers: { "content-type": "application/json", origin: base, cookie },
      body: JSON.stringify({ provider: "microsoft", callbackURL: page + "?done=1", errorCallbackURL: page + "?via=microsoft" }),
    }));
    assert.equal(started.status, 200, await started.clone().text());
    const authorize = new URL((await started.json()).url);
    requestedTenant = authorize.pathname.split("/")[1]!;
    assert.equal(authorize.searchParams.get("redirect_uri"), base + "/api/auth/callback/microsoft");
    assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authorize.searchParams.get("scope"), "openid profile email");
    const state = authorize.searchParams.get("state")!;
    const finished = await auth.handler(new Request(`${base}/api/auth/callback/microsoft?${new URLSearchParams({ code: "code", state })}`, {
      headers: { cookie: [cookie, cookies(started)].filter(Boolean).join("; ") },
    }));
    assert.equal(finished.status, 302);
    return { auth, requestedTenant, cookie: cookies(finished), location: finished.headers.get("location")! };
  } finally {
    mock.mock.restore();
  }
}

const refusal = (location: string) => new URL(location, base).searchParams.get("error");

/** Press Continue with Microsoft Teams and come back from Microsoft with these claims. */
async function signIn(t: TestContext, claims: Claims, key = privateKey) {
  emails.add(teamsOnlyEmail(claims));
  const { auth, requestedTenant, cookie, location } = await visitMicrosoft(t, claims, "sign-in/social", "/login", "", key);
  const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
  assert.equal(location === "/login?done=1", !!session, location);
  if (!session) return { refused: refusal(location), requestedTenant };
  userIds.add(session.user.id);
  const teams = await db.query.member.findMany({ where: { userId: session.user.id }, columns: { id: true, organizationId: true, role: true } });
  return { cookie, requestedTenant, userId: session.user.id, email: session.user.email, verified: session.user.emailVerified,
    activeTeam: session.session.activeOrganizationId ?? null, teams };
}

/** Press Connect in the profile while signed in. Returns the error, or null when the account was connected. */
async function connect(t: TestContext, cookie: string, claims: Claims) {
  const { location } = await visitMicrosoft(t, claims, "link-social", "/account", cookie);
  if (location === "/account?done=1") return null;
  return refusal(location) ?? assert.fail(location);
}

/** A first private message in Teams from the same person. Returns who Waka takes them for. */
async function messageInTeams(team: { tenant: string }, person: Claims, profile: Record<string, unknown> = {}) {
  const from = { id: "29:" + person.oid, aadObjectId: person.oid, name: "Erin Employee" };
  const target = { conversationType: "personal", replyToActivityId: null, request: async () => ({ ok: true, body: {
    ...from, tenantId: team.tenant, userRole: "user", email: person.email, userPrincipalName: person.email, ...profile,
  } }) } as unknown as TeamsHandle;
  const admitted = await admitTeamsMessage({
    id: randomUUID(), tenantId: team.tenant, scope: "personal", from, recipient: { id: "bot" }, serviceUrl, text: "hello", attachments: [],
    isBotMentioned: false, conversation: { id: "dm-" + person.oid }, raw: { timestamp: new Date().toISOString() },
  } as unknown as Parameters<typeof admitTeamsMessage>[0], target, async () => {});
  if (admitted) userIds.add(admitted.auth.principalId);
  return admitted?.auth.principalId ?? null;
}

const memberCount = (organizationId: string) => db.$count(tables.member, eq(tables.member.organizationId, organizationId));

before(async () => {
  blobs = await mkdtemp(join(tmpdir(), "teams-sign-in-"));
  Object.assign(process.env, {
    CHANNEL_SECRET_KEY: "teams-sign-in-test-key", BETTER_AUTH_URL: base, BETTER_AUTH_SECRET: "local-test-secret-at-least-32-chars",
    TEAMS_SIGN_IN: "1", TEAMS_APP_ID: appId, TEAMS_APP_PASSWORD: "local-secret", TEAMS_TENANT_ID: "", WAKA_MULTI_TEAM: "1", WAKA_LOCAL_BLOB_DIR: blobs,
  });
  delete process.env.DUB_API_KEY;
  resetAuthForTests();
});

afterEach(async () => {
  if (teamIds.size) {
    await db.delete(tables.chatStateCache).where(inArray(tables.chatStateCache.keyPrefix, [...teamIds].map(id => "openwaka:teams-history:" + id)));
    await db.delete(tables.organization).where(inArray(tables.organization.id, [...teamIds]));
  }
  if (userIds.size) await db.delete(tables.user).where(inArray(tables.user.id, [...userIds]));
  if (emails.size) await db.delete(tables.user).where(inArray(tables.user.email, [...emails]));
  for (const created of [teamIds, userIds, emails]) created.clear();
  process.env.TEAMS_TENANT_ID = "";
  resetAuthForTests();
});

after(async () => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  resetAuthForTests();
  await rm(blobs, { recursive: true, force: true });
  await db.$client.end();
});

test("a new employee joins the linked team, opens it, and is the same person in Teams", async (t) => {
  t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2020-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "" });
  const team = await addTeam();
  const person = employee(team.tenant);
  const events = captureProductEvents(t);
  const signedIn = await signIn(t, person);
  assert.deepEqual([signedIn.email, signedIn.verified, signedIn.activeTeam, signedIn.requestedTenant], [person.email, true, team.id, "organizations"]);
  assert.equal(await canCreateTeam(signedIn.userId), false, "joining does not require permission to create a team");
  assert.deepEqual(signedIn.teams?.map(({ organizationId, role }) => [organizationId, role]), [[team.id, "member"]]);
  const account = await db.query.account.findFirst({ where: { userId: signedIn.userId } });
  assert.deepEqual([account?.providerId, account?.accountId], ["microsoft", `${person.tid}:${person.oid}`]);

  const sent = [await events.next(), await events.next(), await events.next()];
  assert.equal(sent.find(({ event }) => event === "waka_signed_up")?.properties.method, "microsoft");
  assert.deepEqual(ownProperties(requireRow(sent.find(({ event }) => event === "waka_channel_member_joined"))),
    { product: "waka", source: "web", org_id: team.id, channel: "teams", account_kind: "account" });

  // The Teams profile has another address, so only the Microsoft identity connects the two.
  assert.equal(await messageInTeams(team, person, { email: "alias@example.test", userPrincipalName: "other@example.test" }), signedIn.userId);
  const again = await signIn(t, person);
  assert.deepEqual([again.userId, again.activeTeam, again.teams], [signedIn.userId, team.id, signedIn.teams]);
  assert.equal((await events.next()).event, "waka_signed_in");
  await events.none();
});

test("an existing account with the same verified email is used and keeps its other team", async (t) => {
  const team = await addTeam();
  const person = employee(team.tenant);
  const userId = await addUser(String(person.email));
  const own = randomUUID();
  teamIds.add(own);
  await db.insert(tables.organization).values({ id: own, name: "Own team", slug: own });
  await addMember(own, userId, "admin");
  const signedIn = await signIn(t, person);
  assert.equal(signedIn.userId, userId);
  assert.equal(signedIn.activeTeam, team.id);
  assert.deepEqual(new Map(signedIn.teams?.map(row => [row.organizationId, row.role])), new Map([[own, "admin"], [team.id, "member"]]));
});

test("an existing account whose own email was never verified is not linked", async (t) => {
  const team = await addTeam();
  const person = employee(team.tenant);
  const userId = await addUser(String(person.email), false);
  assert.equal((await signIn(t, person)).refused, "account_not_linked");
  assert.equal(await db.$count(tables.account, eq(tables.account.userId, userId)), 0);
});

test("a Teams-only account becomes the web account in place, even with automatic joining off", async (t) => {
  const team = await addTeam({ allowAutoJoin: false });
  const person = employee(team.tenant);
  const before = await addTeamsOnly(team.id, person);
  const signedIn = await signIn(t, person);
  assert.deepEqual([signedIn.userId, signedIn.email, signedIn.verified, signedIn.activeTeam], [before.userId, person.email, true, team.id]);
  assert.deepEqual(signedIn.teams, [{ id: before.memberId, organizationId: team.id, role: "member" }]);
  assert.equal(await messageInTeams(team, person), before.userId);
});

test("a Teams-only account merges into a separate web account with its tasks, connections and files", async (t) => {
  for (const alreadyMember of [false, true]) {
    const team = await addTeam();
    const person = employee(team.tenant);
    const from = await addTeamsOnly(team.id, person);
    const userId = await addUser(String(person.email));
    const ownMembership = alreadyMember ? await addMember(team.id, userId, "admin") : null;
    const chat = await ensureChat({ organizationId: team.id, platform: "teams", chatType: "p2p", channelId: "dm", threadRootId: from.memberId });
    const reminderId = randomUUID();
    await db.insert(tables.reminder).values({ id: reminderId, organizationId: team.id, createdByUserId: from.userId, chatId: chat.id, title: "Weekly report",
      instruction: "Send it", kind: "weekly", weekdays: [1], minuteOfDay: 540, timeZone: "UTC", visibility: "personal" });
    const connectionId = randomUUID();
    await db.insert(tables.connection).values({ id: connectionId, organizationId: team.id, provider: "notion", ownerMemberId: from.memberId, connectedByUserId: from.userId, remoteUserId: "remote" });
    const doc = async (title: string, createdByUserId: string | null, readers: string[]) => {
      const id = randomUUID();
      await db.insert(tables.doc).values({ id, organizationId: team.id, title, createdByUserId, visibility: "specific" });
      if (readers.length) await db.insert(tables.docMemberAccess).values(readers.map(reader => ({ docId: id, organizationId: team.id, memberId: reader, grantedByUserId: from.userId })));
      return id;
    };
    const own = ownMembership ? [ownMembership] : [];
    const shared = await doc("Shared with both", null, [from.memberId, ...own]);
    const theirs = await doc("Shared from Teams with the web account", from.userId, own);
    const mine = await doc("Shared from the web with Teams", userId, ownMembership ? [from.memberId] : []);
    const versionId = randomUUID();
    await db.insert(tables.docVersion).values({ id: versionId, docId: theirs, number: 1, size: 1, sha256: versionId, sourceSha256: versionId, createdByUserId: from.userId });
    await db.insert(tables.docVersionSource).values({ versionId, name: "sales", memberId: from.memberId, connectionId, operation: "read", input: {}, selection: { rows: "", fields: [] }, refreshMinutes: 60, nextAttemptAt: new Date() });
    const saveWebsite = (owner: string, site: string) => db.insert(tables.browserSignIn)
      .values({ organizationId: team.id, userId: owner, site, stateSealed: `${owner} ${site}`, allowedHosts: [site] });
    await saveWebsite(from.userId, "teams.example");
    await saveWebsite(from.userId, "both.example");
    if (ownMembership) await saveWebsite(userId, "both.example");
    const objects = workspaceBlobStore().objects();
    const file = (owner: string, path: string) => `${team.id}/member/${owner}/${path}`;
    await objects.put(file(from.userId, "inbox/report.txt"), Buffer.from("from Teams"));
    await objects.put(file(from.userId, "notes.txt"), Buffer.from("Teams notes"));
    await objects.put(file(userId, "notes.txt"), Buffer.from("web notes"));

    const signedIn = await signIn(t, person);
    assert.deepEqual([signedIn.userId, signedIn.activeTeam], [userId, team.id]);
    const memberId = ownMembership ?? from.memberId;
    assert.deepEqual(signedIn.teams, [{ id: memberId, organizationId: team.id, role: alreadyMember ? "admin" : "member" }]);
    assert.equal(await db.query.user.findFirst({ where: { id: from.userId } }), undefined);
    assert.equal(await memberCount(team.id), 2);
    const reminder = await db.query.reminder.findFirst({ where: { id: reminderId }, with: { chat: true } });
    assert.deepEqual([reminder?.createdByUserId, reminder?.chat?.threadRootId], [userId, memberId]);
    const connection = await db.query.connection.findFirst({ where: { id: connectionId } });
    assert.deepEqual([connection?.ownerMemberId, connection?.connectedByUserId], [memberId, userId]);
    const readers = async (docId: string) => (await db.query.docMemberAccess.findMany({ where: { docId } })).map(row => [row.memberId, row.grantedByUserId]);
    assert.deepEqual([await readers(shared), await readers(theirs), await readers(mine)], [[[memberId, userId]], [], []], "Doc access follows once, and nobody reads their own Doc by grant");
    assert.equal((await db.query.docVersionSource.findFirst({ where: { versionId } }))?.memberId, memberId, "Live Doc data keeps refreshing");
    const websites = await db.query.browserSignIn.findMany({ where: { organizationId: team.id }, orderBy: { site: "asc" } });
    assert.deepEqual(websites.map(row => [row.userId, row.site, row.stateSealed]), [
      [userId, "both.example", `${ownMembership ? userId : from.userId} both.example`], [userId, "teams.example", `${from.userId} teams.example`],
    ], "Saved website sign-ins follow, and the web account's own one stays");
    const text = async (path: string) => Buffer.from((await objects.get(file(userId, path)))!.bytes).toString();
    assert.deepEqual([await text("inbox/report.txt"), await text("notes.txt"), await text("from-teams/notes.txt")], ["from Teams", "web notes", "Teams notes"]);
    for await (const left of objects.list(file(from.userId, ""))) assert.fail(left.key);
    assert.equal(await messageInTeams(team, person), userId);
  }
});

test("a guest never joins or opens a Teams-only account", async (t) => {
  const team = await addTeam();
  for (const [reason, guest] of Object.entries({
    "guest": { acct: 1 },
    "member status missing": { acct: undefined },
    "homed in another organization": { idp: `https://sts.windows.net/${randomUUID()}/` },
    "personal account": { idp: "live.com" },
    "external sign-in name": { preferred_username: "guest_partner.example#EXT#@example.test" },
  })) {
    const verified = await signIn(t, employee(team.tenant, guest));
    assert.deepEqual([verified.teams, verified.activeTeam], [[], null], reason);
    assert.equal((await signIn(t, employee(team.tenant, { ...guest, xms_edov: undefined }))).refused, "unable_to_get_user_info", reason);
    const earlier = employee(team.tenant, { ...guest, xms_edov: undefined });
    const { userId } = await addTeamsOnly(team.id, earlier);
    assert.equal((await signIn(t, earlier)).refused, "unable_to_get_user_info", reason);
    assert.equal(await db.$count(tables.account, eq(tables.account.userId, userId)), 0);
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  }
  assert.equal(await memberCount(team.id), 1);
});

test("someone who was removed stays out until an admin lets them back in", async (t) => {
  const team = await addTeam();
  const block = tables.slackAutoJoinBlock;
  for (const blocked of [(person: Claims) => String(person.email), teamsOnlyEmail]) {
    const person = employee(team.tenant);
    await db.insert(block).values({ organizationId: team.id, email: blocked(person) });
    const signedIn = await signIn(t, person);
    assert.deepEqual([signedIn.teams, signedIn.activeTeam], [[], null]);
    // Without a verified address there is no account to give them.
    const unverified = employee(team.tenant, { xms_edov: false });
    await db.insert(block).values({ organizationId: team.id, email: blocked(unverified) });
    assert.equal((await signIn(t, unverified)).refused, "unable_to_get_user_info");
  }

  // Joined on the web, then removed: neither door opens again, whatever address the profile shows now.
  const person = employee(team.tenant);
  const joined = await signIn(t, person);
  await db.delete(tables.member).where(eq(tables.member.userId, joined.userId!));
  await db.insert(block).values({ organizationId: team.id, email: String(person.email) });
  assert.deepEqual((await signIn(t, person)).teams, []);
  assert.equal(await messageInTeams(team, person, { email: "renamed@example.test", userPrincipalName: "renamed@example.test" }), null);
  await db.delete(block).where(eq(block.email, String(person.email)));
  await addMember(team.id, joined.userId!);
  assert.equal((await signIn(t, person)).activeTeam, team.id);
  assert.equal(await messageInTeams(team, person), joined.userId);
});

test("someone who signed in before joining stays out after removal, even with a renamed profile", async (t) => {
  const team = await addTeam({ allowAutoJoin: false });
  const person = employee(team.tenant);
  const renamed = { email: "renamed@example.test", userPrincipalName: "renamed@example.test" };
  const { userId, teams } = await signIn(t, person);
  assert.deepEqual(teams, []);
  await addMember(team.id, userId!);
  assert.equal(await messageInTeams(team, person, renamed), userId);
  await db.delete(tables.member).where(eq(tables.member.userId, userId!));
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: team.id, email: String(person.email) });
  await db.update(tables.teamsConnection).set({ allowAutoJoin: true }).where(eq(tables.teamsConnection.organizationId, team.id));
  assert.equal(await messageInTeams(team, person, renamed), null);
  assert.equal(await memberCount(team.id), 1); // Only the admin.
});

test("with automatic joining off, a new person gets an account but no team", async (t) => {
  const team = await addTeam({ allowAutoJoin: false });
  const signedIn = await signIn(t, employee(team.tenant));
  assert.deepEqual([signedIn.teams, signedIn.activeTeam], [[], null]);
  assert.equal((await signIn(t, employee(team.tenant, { xms_edov: undefined }))).refused, "unable_to_get_user_info");
  assert.equal(await memberCount(team.id), 1);
});

test("the Teams access lists decide who joins on their own", async (t) => {
  const team = await addTeam();
  const list = (email: unknown, access: "allow" | "block") =>
    db.insert(tables.teamsAccessEntry).values({ connectionId: team.connectionId, email: String(email).toLowerCase(), access });

  // Any address in the token can block, also one Microsoft did not verify.
  const blocked = employee(team.tenant), alias = newEmail("blocked");
  await list(alias, "block");
  assert.deepEqual((await signIn(t, { ...blocked, preferred_username: alias })).teams, []);
  assert.equal((await signIn(t, employee(team.tenant, { preferred_username: alias, xms_edov: undefined }))).refused, "unable_to_get_user_info");

  const listed = employee(team.tenant), unverified = employee(team.tenant, { xms_edov: undefined });
  const existing = employee(team.tenant);
  const { memberId } = await addTeamsOnly(team.id, existing);
  await list(listed.email, "allow");
  await list(unverified.email, "allow");
  assert.deepEqual((await signIn(t, employee(team.tenant))).teams, [], "not on the list");
  assert.equal((await signIn(t, unverified)).refused, "unable_to_get_user_info", "an unverified address cannot claim a place on the list");
  await db.update(tables.teamsConnection).set({ allowAutoJoin: false }).where(eq(tables.teamsConnection.id, team.connectionId));
  assert.equal((await signIn(t, listed)).activeTeam, team.id);
  // The lists cover Teams, so someone already on the team still opens the web console.
  assert.deepEqual((await signIn(t, existing)).teams?.map(({ id }) => id), [memberId]);
});

test("an unverified email never reaches the account that owns it", async (t) => {
  const team = await addTeam();
  for (const xms_edov of [undefined, false, 0, "0", "false"]) {
    const victim = await addUser();
    const { email } = await db.query.user.findFirst({ where: { id: victim } }).then(requireRow);
    const person = employee(team.tenant, { email, preferred_username: email, xms_edov, email_verified: true, verified_primary_email: [email] });
    const signedIn = await signIn(t, person);
    // An employee still gets in, as the Teams-only person they are.
    assert.notEqual(signedIn.userId, victim);
    assert.deepEqual([signedIn.email, signedIn.verified, signedIn.activeTeam], [teamsOnlyEmail(person), false, team.id]);
    assert.equal(await canCreateTeam(signedIn.userId), false);
    assert.equal(await db.$count(tables.account, eq(tables.account.userId, victim)), 0);
  }
  // From an organization without a team there is nothing to sign in to, and no account is made with the claimed address.
  const { email } = await db.query.user.findFirst({ where: { id: team.adminId } }).then(requireRow);
  const stranger = employee(randomUUID(), { email, xms_edov: undefined });
  assert.equal((await signIn(t, stranger)).refused, "unable_to_get_user_info");
  assert.equal(await db.query.user.findFirst({ where: { email: teamsOnlyEmail(stranger) } }), undefined);
});

test("a Teams-only sign-in takes its verified address once Microsoft reports one", async (t) => {
  const team = await addTeam();
  const person = employee(team.tenant, { xms_edov: undefined });
  const first = await signIn(t, person);
  assert.equal(first.email, teamsOnlyEmail(person));
  const second = await signIn(t, { ...person, xms_edov: "1" });
  assert.deepEqual([second.userId, second.email, second.verified, second.teams], [first.userId, person.email, true, first.teams]);
});

test("the wrong organization, a forged token and a personal account are refused", async (t) => {
  const team = await addTeam();
  const outsider = await signIn(t, employee(randomUUID()));
  assert.deepEqual([outsider.teams, outsider.activeTeam], [[], null], "an unlinked organization joins no team");
  for (const [reason, claims] of Object.entries({
    "issuer of another organization": employee(team.tenant, { iss: `${authority}/${randomUUID()}/v2.0` }),
    "another application": employee(team.tenant, { aud: randomUUID() }),
    "personal account": employee(consumers),
    "no object ID": employee(team.tenant, { oid: "" }),
  })) assert.equal((await signIn(t, claims)).refused, "unable_to_get_user_info", reason);
  assert.equal((await signIn(t, employee(team.tenant), forged.privateKey)).refused, "unable_to_get_user_info");

  process.env.TEAMS_TENANT_ID = team.tenant;
  resetAuthForTests();
  assert.equal((await signIn(t, employee(randomUUID()))).refused, "unable_to_get_user_info");
  const allowed = await signIn(t, employee(team.tenant));
  assert.deepEqual([allowed.requestedTenant, allowed.activeTeam], [team.tenant, team.id]);
  assert.equal(teamsIdentityFrom(employee(team.tenant), [team.tenant])?.internal, true);
});

test("a full team takes nobody else, and a Teams-only member stays one", async (t) => {
  const team = await addTeam();
  const users = Array.from({ length: 99 }, () => ({ id: randomUUID(), name: "Seat", email: newEmail("seat"), emailVerified: true }));
  for (const { id } of users) userIds.add(id);
  await db.insert(tables.user).values(users);
  await db.insert(tables.member).values(users.map(({ id: userId }) => ({ id: randomUUID(), organizationId: team.id, userId, role: "member" })));
  assert.deepEqual((await signIn(t, employee(team.tenant))).teams, []);
  const person = employee(team.tenant);
  const { userId } = await addTeamsOnly(team.id, person);
  const signedIn = await signIn(t, person);
  assert.deepEqual([signedIn.userId, signedIn.email, signedIn.activeTeam], [userId, teamsOnlyEmail(person), team.id]);
  // A separate web account cannot take over the membership either, and nothing is lost.
  const other = employee(team.tenant);
  const kept = await addTeamsOnly(team.id, other);
  await addUser(String(other.email));
  assert.deepEqual((await signIn(t, other)).teams, []);
  assert.ok(await db.query.member.findFirst({ where: { id: kept.memberId, userId: kept.userId } }));
});

test("connecting a Microsoft account with another email makes both the same person in Teams", async (t) => {
  const team = await addTeam();
  const own = employee(team.tenant);
  const web = await signIn(t, own);
  // The same person's work account, which already used Waka in Teams.
  const work = employee(team.tenant);
  const teamsOnly = await messageInTeams(team, work);
  assert.notEqual(teamsOnly, web.userId);

  assert.equal(await connect(t, web.cookie!, employee(team.tenant, { xms_edov: undefined })), "unable_to_get_user_info");
  assert.equal(await connect(t, web.cookie!, work), null);
  assert.equal(await connect(t, web.cookie!, work), null, "connecting it again changes nothing");
  const accounts = await db.query.account.findMany({ where: { userId: web.userId }, columns: { accountId: true } });
  assert.deepEqual(accounts.map(row => row.accountId).sort(), [own, work].map(({ tid, oid }) => `${tid}:${oid}`).sort());
  const user = await db.query.user.findFirst({ where: { id: web.userId }, columns: { email: true } });
  assert.equal(user?.email, own.email, "the Setall email stays");
  assert.equal(await messageInTeams(team, work), web.userId);

  // Connecting moves nothing. The next sign-in with that account merges the earlier Teams-only one.
  assert.ok(await db.query.user.findFirst({ where: { id: teamsOnly! } }));
  assert.equal((await signIn(t, work)).userId, web.userId);
  assert.equal(await db.query.user.findFirst({ where: { id: teamsOnly! } }), undefined);

  const other = await signIn(t, employee(team.tenant));
  assert.equal(await connect(t, other.cookie!, work), "account_already_linked_to_different_user");
});

test("the provider and its button need the switch and complete Teams settings", async () => {
  assert.equal(socialProviders().microsoft, true);
  for (const [name, value] of [["TEAMS_SIGN_IN", ""], ["TEAMS_SIGN_IN", "0"], ["TEAMS_APP_ID", ""], ["TEAMS_APP_PASSWORD", ""], ["TEAMS_TENANT_ID", "not-a-directory"]] as const) {
    const previous = process.env[name];
    process.env[name] = value;
    resetAuthForTests();
    try {
      assert.equal(socialProviders().microsoft, false, name);
      const response = await (await getAuth()).handler(new Request(`${base}/api/auth/sign-in/social`, {
        method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ provider: "microsoft", callbackURL: "/login" }),
      }));
      assert.equal(response.status, 404, name);
    } finally {
      process.env[name] = previous;
    }
  }
  resetAuthForTests();
  // A token posted by the browser skips the authorization code, so it is not accepted at all.
  const direct = await (await getAuth()).handler(new Request(`${base}/api/auth/sign-in/social`, {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ provider: "microsoft", idToken: { token: "a.b.c" } }),
  }));
  assert.equal(direct.status, 404);
});

test("with the Teams channel off for the team, nobody joins through it", async (t) => {
  const team = await addTeam({ enabled: false });
  assert.deepEqual((await signIn(t, employee(team.tenant))).teams, []);
  assert.equal((await signIn(t, employee(team.tenant, { xms_edov: undefined }))).refused, "unable_to_get_user_info");
});

test("after signing in, the person opens a file card from a Teams room", async (t) => {
  const team = await addTeam();
  const file = { purpose: "teams-room-file", orgId: team.id, installation: team.connectionId, tenant: team.tenant, room: "room", scope: "groupChat",
    botId: "bot", serviceUrl, filename: "Q4.txt", expiresAt: Date.now() + 60_000, fileId: randomUUID() };
  await workspaceBlobStore().objects().put(`${team.id}/teams-downloads/${file.expiresAt}/${file.fileId}`, Buffer.from("figures"));
  const ticket = sealChannelSecret(JSON.stringify(file));
  const people = [employee(team.tenant), employee(team.tenant, { xms_edov: undefined }), employee(team.tenant)];
  const signedIn = [];
  for (const person of people) signedIn.push(await signIn(t, person));
  // The second person has no verified address. The third is not in the room.
  t.mock.method(globalThis, "fetch", async (input: string) => new URL(input).hostname === "login.microsoftonline.com"
    ? Response.json({ access_token: "fixture", expires_in: 3600 })
    : Response.json(people.slice(0, 2).map(({ oid }) => ({ id: oid, aadObjectId: oid, tenantId: team.tenant, userRole: "user",
      email: "alias@example.test", userPrincipalName: oid + "@example.test" }))));
  const open = async (cookie: string) => openTeamsFile(new Request(`${base}/api/teams/files/${ticket}`, { headers: { cookie } }), { params: Promise.resolve({ ticket }) });
  assert.equal((await open("")).status, 303);
  for (const [index, status] of [200, 200, 404].entries()) {
    const response = await open(signedIn[index]!.cookie!);
    assert.equal(response.status, status, String(index));
    if (status === 200) assert.equal(await response.text(), "figures");
  }
});
