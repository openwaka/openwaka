import { db, openChannelSecret, requireRow, sealChannelSecret, tables } from "@waka/db";
import { and, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test, type TestContext } from "node:test";

import { GET as directInstall } from "../../app/api/slack/install/route";
import { GET as callback } from "../../app/api/slack/oauth/callback/route";
import { captureProductEvents, ownProperties, type SentEvent } from "../analytics/capture-fixture";
import { CLICK_COOKIES, consentedClick } from "../analytics/ad-click";
import { getAuth, resetAuthForTests } from "../auth/auth";
import { invalidateSlackConnections } from "../slack-connection";
import { TEAM_NAME_MAX } from "../team-settings";

const base = "https://app.example.test";
const saved = { ...process.env };
const workspace = { id: "TDIRECT", name: "Acme Workspace" };
const userIds = new Set<string>();
const emails = new Set<string>();

function newEmail(label: string) {
  const email = `${label}-${randomUUID()}@example.test`;
  emails.add(email);
  return email;
}

async function addUser(email: string, emailVerified = true) {
  const id = randomUUID();
  await db.insert(tables.user).values({ id, name: "Existing", email, emailVerified });
  userIds.add(id);
  return id;
}

async function addTeam(userId: string, role = "admin", name = "Existing team") {
  const id = randomUUID();
  await db.insert(tables.organization).values({ id, name, slug: id });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: id, userId, role });
  return id;
}

async function connect(organizationId: string, createdById: string, botToken = "xoxb-incumbent", slackTeamId = workspace.id) {
  await db.insert(tables.slackConnection).values({
    organizationId, slackTeamId, slackTeamName: "Before", botUserId: "UOLD", appId: "ADIRECT", createdById, botTokenSealed: sealChannelSecret(botToken),
  });
}

const cookiePair = (value: string) => value.split(";")[0]!;

/** A browser that is already signed in, with a real session. */
async function signedIn(userId: string, organizationId?: string) {
  const { headers } = await (await getAuth()).api.signInSlackInstaller({
    headers: new Headers(), body: { provider: "slack", account: { userId }, organizationId }, returnHeaders: true,
  });
  return headers.getSetCookie().map(cookiePair).join("; ");
}

function readSession(cookie: string) {
  return getAuth().then((auth) => auth.api.getSession({ headers: new Headers({ cookie }) }));
}

type SlackOptions = { email?: string; user?: Record<string, unknown>; profile?: Record<string, unknown>; token?: string; team?: { id: string; name: string }; installation?: Record<string, unknown> };

/** Slack's answers for one installer. Records each method called with its bearer token. */
function slackApi(t: TestContext, { email, user, profile, token = "xoxb-new", team = workspace, installation }: SlackOptions = {}) {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://slack.com");
    const method = url.pathname.replace("/api/", "");
    // The installer's welcome DM runs after the response. slack-connection.test.ts covers it.
    if (method === "chat.postMessage") return Response.json({ ok: true });
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    calls.push(method.startsWith("oauth") ? method : `${method} ${authorization.replace("Bearer ", "")}`);
    if (method === "oauth.v2.access") {
      return Response.json({
        ok: true, token_type: "bot", access_token: token, team, bot_user_id: "UBOT", app_id: "ADIRECT", authed_user: { id: "UINSTALLER" }, ...installation,
      });
    }
    if (method === "users.info") {
      assert.equal(init?.method, "POST");
      assert.equal((init?.body as URLSearchParams).get("user"), "UINSTALLER");
      return Response.json({ ok: true, user: {
        id: "UINSTALLER", team_id: team.id, deleted: false, is_bot: false, is_app_user: false, is_restricted: false, is_ultra_restricted: false,
        is_email_confirmed: true, tz: "America/Sao_Paulo", ...user,
        profile: { email, real_name: "Ada Installer", ...profile },
      } });
    }
    assert.ok(method === "apps.uninstall" || method === "auth.revoke", method);
    return Response.json({ ok: true });
  });
  return calls;
}

async function start(cookie = "", query = "") {
  const response = await directInstall(new Request(`${base}/api/slack/install${query}`, { headers: { cookie, "accept-language": "pt-BR" } }));
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get("location")!);
  const setCookie = response.headers.get("set-cookie");
  return { location, setCookie, state: location.searchParams.get("state") ?? "", pending: setCookie ? cookiePair(setCookie) : "" };
}

async function finish({ state, pending }: { state: string; pending: string }, { cookie = "", query = { code: "code" } as Record<string, string> } = {}) {
  const response = await callback(new Request(`${base}/api/slack/oauth/callback?${new URLSearchParams({ state, ...query })}`, {
    headers: { cookie: [cookie, pending].filter(Boolean).join("; ") },
  }));
  assert.equal(response.status, 302);
  const set = response.headers.getSetCookie();
  assert.equal(set.filter((line) => /^waka_slack_oauth=; Path=\/api\/slack\/oauth\/callback; Max-Age=0; HttpOnly; SameSite=Lax; Secure$/.test(line)).length, 1);
  const location = new URL(response.headers.get("location")!);
  assert.equal(location.origin, base);
  const session = set.findLast((line) => line.startsWith("__Secure-better-auth.session_token="));
  return { path: location.pathname + location.search, session, sessionCookie: session ? cookiePair(session) : "", set };
}

/** Sign-in that continues to the install, with the reason. */
const loginWithInstall = (result: string) => `/login?next=${encodeURIComponent("/channels?install=slack")}&slack=${result}`;

const userByEmail = (email: string) => db.query.user.findFirst({ where: { email } });
const connection = () => db.query.slackConnection.findFirst({ where: { slackTeamId: workspace.id } });
const teamsOf = (userId: string) => db.query.member.findMany({ where: { userId }, columns: { organizationId: true, role: true } });

before(() => {
  Object.assign(process.env, {
    CHANNEL_SECRET_KEY: "slack-direct-install-test-key", BETTER_AUTH_URL: base, BETTER_AUTH_SECRET: "local-test-secret-at-least-32-chars",
    SLACK_CLIENT_ID: "local-client", SLACK_CLIENT_SECRET: "local-secret", SLACK_SIGNING_SECRET: "local-signing", WAKA_MULTI_TEAM: "1",
  });
  delete process.env.WAKA_E2E_SLACK_ORIGIN;
  delete process.env.DUB_API_KEY;
  resetAuthForTests();
});

afterEach(async () => {
  const created = emails.size ? await db.select({ id: tables.user.id }).from(tables.user).where(inArray(tables.user.email, [...emails])) : [];
  const ids = [...new Set([...userIds, ...created.map(({ id }) => id)])];
  if (ids.length) {
    const teams = await db.select({ id: tables.member.organizationId }).from(tables.member).where(inArray(tables.member.userId, ids));
    if (teams.length) await db.delete(tables.organization).where(inArray(tables.organization.id, teams.map(({ id }) => id)));
    await db.delete(tables.user).where(inArray(tables.user.id, ids));
  }
  userIds.clear();
  emails.clear();
  invalidateSlackConnections();
});

after(async () => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  resetAuthForTests();
  await db.$client.end();
});

test("the public install sends a signed-out visitor to Slack with a sealed, callback-only cookie", async () => {
  const { location, setCookie, state, pending } = await start();
  assert.equal(location.origin + location.pathname, "https://slack.com/oauth/v2/authorize");
  assert.equal(location.searchParams.get("client_id"), "local-client");
  assert.equal(location.searchParams.get("redirect_uri"), `${base}/api/slack/oauth/callback`);
  assert.ok(location.searchParams.get("scope")!.split(",").includes("users:read.email"));
  assert.match(setCookie!, /; Path=\/api\/slack\/oauth\/callback; Max-Age=1800; HttpOnly; SameSite=Lax; Secure$/);
  assert.equal(Buffer.from(state, "base64url").length, 24);
  assert.ok(!pending.includes(state));
  const { expiresAt, ...sealed } = JSON.parse(openChannelSecret(pending.slice(pending.indexOf("=") + 1)));
  assert.deepEqual(sealed, { mode: "direct_install", userId: null, locale: "pt-BR", state });
  assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 1_800_000);
});

test("the install keeps the callback address registered in Slack after a domain change", async (t) => {
  t.mock.property(process, "env", { ...process.env, WAKA_OAUTH_CALLBACK_ORIGIN: "https://old.example.org" });
  assert.equal((await start()).location.searchParams.get("redirect_uri"), "https://old.example.org/api/slack/oauth/callback");
});

test("the public install explains a deployment without a Slack app", async (t) => {
  t.mock.property(process, "env", { ...process.env, SLACK_SIGNING_SECRET: " " });
  const events = captureProductEvents(t);
  const signedOut = await start();
  assert.equal(signedOut.location.pathname + signedOut.location.search, "/login?slack=not_configured");
  assert.equal(signedOut.setCookie, null);
  const failed = await events.next();
  assert.deepEqual([failed.event, failed.properties.phase, failed.properties.reason], ["waka_connection_failed", "start", "configuration"]);
  assert.equal(failed.options?.process_person_profile, false);
  const visitor = await start(await signedIn(await addUser(newEmail("unconfigured"))));
  assert.equal(visitor.location.pathname + visitor.location.search, "/channels?slack=not_configured");
});

test("a first install creates a verified account and a team named after the workspace, and signs in", async (t) => {
  const email = newEmail("cold");
  const name = `  Acme   ${"é".repeat(80)} `;
  const calls = slackApi(t, { email: email.toUpperCase(), team: { ...workspace, name } });
  const emailed: unknown[] = [];
  const slack = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    if (new URL(input).hostname !== "api.resend.com") return slack(input, init);
    emailed.push(init?.body);
    return Response.json({});
  });
  t.mock.property(process, "env", { ...process.env, RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "example.test",
    NEXT_PUBLIC_META_PIXEL_ID: "123456789012345", WAKA_GOOGLE_ADS_ATTRIBUTION: "1", WAKA_META_ADS_ATTRIBUTION: "1" });
  const events = captureProductEvents(t);
  const clicks = [consentedClick({ key: "gclid", id: "google-click" }, Date.now() - 2_000), consentedClick({ key: "fbclid", id: "meta-click" }, Date.now() - 1_000)];
  const result = await finish(await start(), { cookie: `${CLICK_COOKIES.google}=${clicks[0]}; ${CLICK_COOKIES.meta}=${clicks[1]}` });
  assert.equal(result.path, "/channels?slack=connected");
  assert.match(result.session!, /; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=Lax$/);

  const user = requireRow(await userByEmail(email));
  assert.deepEqual([user.emailVerified, user.name, user.timeZone, user.locale], [true, "Ada Installer", "America/Sao_Paulo", "pt-BR"]);
  assert.ok(user.starterCreditsGrantedAt);
  const [team, ...others] = await teamsOf(user.id);
  assert.equal(others.length, 0);
  assert.equal(team.role, "admin");
  const organization = await db.query.organization.findFirst({ where: { id: team.organizationId } }).then(requireRow);
  assert.equal(organization.name, `Acme ${"é".repeat(80)}`.slice(0, TEAM_NAME_MAX));
  assert.equal(organization.starterCreditsEligible, true);
  assert.equal(organization.timeZone, "America/Sao_Paulo");
  const row = requireRow(await connection());
  assert.deepEqual([row.organizationId, row.createdById, row.botUserId, openChannelSecret(row.botTokenSealed)], [team.organizationId, user.id, "UBOT", "xoxb-new"]);
  const session = await readSession(result.sessionCookie);
  assert.equal(session?.user.id, user.id);
  assert.equal(session?.session.activeOrganizationId, team.organizationId);
  assert.deepEqual(calls, ["oauth.v2.access", "users.info xoxb-new"]);

  const started = await events.next();
  assert.equal(started.event, "waka_connection_started");
  assert.equal(started.options?.process_person_profile, false);
  const sent: SentEvent[] = [];
  for (let count = 0; count < 5; count++) sent.push(await events.next());
  await events.none();
  assert.deepEqual(sent.map(({ event }) => event).sort(), ["waka_channel_connected", "waka_channel_welcome_sent", "waka_signed_in", "waka_signed_up", "waka_team_created"]);
  assert.ok(sent.every(({ distinct_id }) => distinct_id === user.id));
  assert.equal(sent.find(e => e.event === "waka_channel_connected")?.properties.entry_point, "direct_install");
  const signup = sent.find(({ event }) => event === "waka_signed_up")!;
  assert.deepEqual(ownProperties(signup), { source: "web", product: "waka", method: "slack", event_id: signup.uuid });
  // The address came from Slack: no welcome email, ad conversion cookie, click or analytics profile.
  assert.deepEqual(emailed, []);
  assert.ok(!result.set.some(line => line.startsWith("waka_meta_reg=")));
  assert.doesNotMatch(JSON.stringify(sent), new RegExp(`${email}|google-click|meta-click`, "i"));
});

test("a verified account without a team is reused and gets a team", async (t) => {
  const email = newEmail("verified");
  const userId = await addUser(email);
  slackApi(t, { email });
  const result = await finish(await start());
  assert.equal(result.path, "/channels?slack=connected");
  const teams = await teamsOf(userId);
  assert.equal(teams.length, 1);
  assert.equal((await connection())?.organizationId, teams[0].organizationId);
  const session = await readSession(result.sessionCookie);
  assert.deepEqual([session?.user.id, session?.session.activeOrganizationId], [userId, teams[0].organizationId]);
});

test("the only team without Slack that a verified account administers is connected", async (t) => {
  const email = newEmail("one-team");
  const userId = await addUser(email);
  const teamId = await addTeam(userId);
  await addTeam(userId, "member", "Joined team");
  slackApi(t, { email });
  const result = await finish(await start());
  assert.equal(result.path, "/channels?slack=connected");
  assert.equal((await connection())?.organizationId, teamId);
  assert.equal((await teamsOf(userId)).length, 2);
  assert.equal((await readSession(result.sessionCookie))?.session.activeOrganizationId, teamId);
});

test("with several teams without Slack, the install gets its own team instead of guessing", async (t) => {
  const email = newEmail("two-teams");
  const userId = await addUser(email);
  const existing: string[] = [await addTeam(userId), await addTeam(userId)];
  slackApi(t, { email });
  assert.equal((await finish(await start())).path, "/channels?slack=connected");
  assert.equal((await teamsOf(userId)).length, 3);
  assert.ok(!existing.includes(requireRow(await connection()).organizationId));
});

test("an admin of the connected team refreshes its token and is signed in", async (t) => {
  const email = newEmail("reinstall");
  const userId = await addUser(email);
  const teamId = await addTeam(userId);
  await connect(teamId, userId);
  const calls = slackApi(t, { email });
  const result = await finish(await start());
  assert.equal(result.path, "/channels?slack=connected");
  const row = requireRow(await connection());
  assert.deepEqual([row.organizationId, row.slackTeamName, openChannelSecret(row.botTokenSealed)], [teamId, workspace.name, "xoxb-new"]);
  assert.equal((await teamsOf(userId)).length, 1);
  const session = await readSession(result.sessionCookie);
  assert.deepEqual([session?.user.id, session?.session.activeOrganizationId], [userId, teamId]);
  assert.deepEqual(calls, ["oauth.v2.access", "users.info xoxb-new"]);
});

test("a workspace another team holds is never taken over, uninstalled or signed in to", async (t) => {
  const owner = await addUser(newEmail("owner"));
  const teamId = await addTeam(owner);
  await connect(teamId, owner);
  const member = newEmail("member");
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: teamId, userId: await addUser(member), role: "member" });
  // A regular member, an outsider with their own team, and someone without an account.
  const outsider = newEmail("outsider");
  await addTeam(await addUser(outsider));
  for (const email of [member, outsider, newEmail("stranger")]) {
    const calls = slackApi(t, { email });
    const result = await finish(await start());
    assert.equal(result.path, "/login?slack=workspace_taken");
    assert.equal(result.session, undefined);
    assert.deepEqual(calls, ["oauth.v2.access", "users.info xoxb-new", "auth.revoke xoxb-new"]);
    t.mock.restoreAll();
  }
  // Slack may hand back the token the team is using. It must keep working.
  const calls = slackApi(t, { email: outsider, token: "xoxb-incumbent" });
  assert.equal((await finish(await start())).path, "/login?slack=workspace_taken");
  assert.deepEqual(calls, ["oauth.v2.access", "users.info xoxb-incumbent"]);
  const row = requireRow(await connection());
  assert.deepEqual([row.organizationId, openChannelSecret(row.botTokenSealed)], [teamId, "xoxb-incumbent"]);
  assert.equal(await userByEmail([...emails].at(-1)!), undefined);
});

test("an unverified admin account does not reach its connected team through Slack", async (t) => {
  const email = newEmail("unverified-admin");
  const userId = await addUser(email, false);
  await connect(await addTeam(userId), userId);
  slackApi(t, { email });
  const result = await finish(await start());
  assert.equal(result.path, "/login?slack=workspace_taken");
  assert.equal(result.session, undefined);
});

test("an unverified account with the installer's email is never signed in to", async (t) => {
  const email = newEmail("unverified");
  const userId = await addUser(email, false);
  await addTeam(userId);
  const calls = slackApi(t, { email });
  const result = await finish(await start());
  assert.equal(result.path, loginWithInstall("sign_in_required"));
  assert.equal(result.session, undefined);
  assert.equal(await connection(), undefined);
  assert.equal(await db.$count(tables.session, eq(tables.session.userId, userId)), 0);
  assert.equal((await userByEmail(email))?.emailVerified, false);
  assert.deepEqual(calls, ["oauth.v2.access", "users.info xoxb-new", "apps.uninstall xoxb-new"]);
});

test("only a full workspace member with a confirmed email can install without signing in", async (t) => {
  const email = newEmail("refused");
  for (const options of [
    { user: { is_email_confirmed: false } }, { user: { is_email_confirmed: undefined } }, { user: { is_restricted: true } },
    { user: { is_restricted: undefined } }, { user: { is_ultra_restricted: true } }, { user: { is_external: true } }, { user: { is_stranger: true } },
    { user: { deleted: true } }, { user: { is_bot: true } }, { user: { is_app_user: true } }, { user: { id: "USOMEONE" } }, { user: { team_id: "TOTHER" } },
    { profile: { email: undefined } }, { profile: { email: " " } }, { profile: { email: "not-an-email" } }, { profile: { email: "wa-1@whatsapp.invalid" } },
    { installation: { authed_user: undefined } },
  ] satisfies SlackOptions[]) {
    const calls = slackApi(t, { email, ...options });
    const result = await finish(await start());
    assert.equal(result.path, loginWithInstall("email_required"), JSON.stringify(options));
    assert.equal(result.session, undefined);
    assert.equal(calls.at(-1), "apps.uninstall xoxb-new");
    t.mock.restoreAll();
  }
  assert.equal(await userByEmail(email), undefined);
  assert.equal(await connection(), undefined);

  // The same refusal must not remove Waka from a workspace that a team already uses.
  const owner = await addUser(newEmail("owner"));
  await connect(await addTeam(owner), owner);
  const calls = slackApi(t, { email, user: { is_email_confirmed: false } });
  assert.equal((await finish(await start())).path, loginWithInstall("email_required"));
  assert.deepEqual(calls, ["oauth.v2.access", "users.info xoxb-new", "auth.revoke xoxb-new"]);
});

test("a missing, mismatched or expired state writes nothing and calls nothing", async (t) => {
  const calls = slackApi(t, { email: newEmail("state") });
  const started = await start();
  const expired = `waka_slack_oauth=${sealChannelSecret(JSON.stringify({ mode: "direct_install", userId: null, locale: null, state: started.state, expiresAt: Date.now() - 1 }))}`;
  for (const attempt of [{ ...started, pending: "" }, { ...started, pending: "waka_slack_oauth=tampered" }, { ...started, state: "wrong" }, { ...started, pending: expired }]) {
    const result = await finish(attempt);
    assert.equal(result.path, loginWithInstall("invalid_state"));
    assert.equal(result.session, undefined);
  }
  // Signed in at the start: the callback must return to the same account.
  const cookie = await signedIn(await addUser(newEmail("starter")));
  const other = await signedIn(await addUser(newEmail("other")));
  const mine = await start(cookie);
  assert.equal((await finish(mine)).path, loginWithInstall("invalid_state"));
  assert.equal((await finish(mine, { cookie: other })).path, "/channels?slack=invalid_state");
  assert.deepEqual(calls, []);
  assert.equal(await connection(), undefined);
});

test("signed-out attempts correlate only within the sealed install and never create a profile", async t => {
  slackApi(t, { user: { is_email_confirmed: false } });
  t.mock.property(process, "env", { ...process.env });
  const events = captureProductEvents(t);
  const ids = new Set<string>();
  for (const reason of ["denied", "identity", "invalid_state", "expired", "configuration"]) {
    const attempt = await start();
    const started = await events.next();
    assert.equal(started.event, "waka_connection_started");
    assert.ok(!ids.has(started.distinct_id));
    ids.add(started.distinct_id);
    const before = Date.now();
    if (reason === "expired") {
      const data = JSON.parse(openChannelSecret(attempt.pending.split("=")[1]!));
      attempt.pending = `waka_slack_oauth=${sealChannelSecret(JSON.stringify({ ...data, expiresAt: before - 1 }))}`;
    }
    if (reason === "invalid_state") attempt.state = "wrong";
    if (reason === "configuration") process.env.SLACK_SIGNING_SECRET = "";
    await finish(attempt, reason === "denied" ? { query: { error: "access_denied" } } : {});
    const failed = await events.next();
    assert.equal(failed.event, "waka_connection_failed");
    assert.equal(failed.distinct_id, started.distinct_id);
    assert.equal(failed.properties.reason, reason);
    assert.equal(failed.properties.phase, "exchange");
    assert.ok(Date.parse(failed.timestamp!) >= before);
    assert.ok(Number(failed.properties.duration_ms) >= (reason === "expired" ? 1_800_000 : 0));
    for (const event of [started, failed]) {
      assert.equal(event.options?.process_person_profile, false);
      assert.equal(event.properties.entry_point, "direct_install");
      assert.equal(event.properties.$groups, undefined);
      assert.ok(!JSON.stringify(event).includes(attempt.location.searchParams.get("state")!));
      assert.doesNotMatch(JSON.stringify(event), /@|xoxb-|access_denied|wrong/);
    }
  }
  await events.none();
});

test("cancelling in Slack and a rejected code return with the reason", async (t) => {
  const calls = slackApi(t, { installation: { ok: false } });
  const cookie = await signedIn(await addUser(newEmail("cancel")));
  assert.equal((await finish(await start(), { query: { error: "access_denied" } })).path, loginWithInstall("denied"));
  assert.equal((await finish(await start(cookie), { cookie, query: { error: "access_denied" } })).path, "/channels?slack=denied");
  assert.deepEqual(calls, []);
  assert.equal((await finish(await start())).path, loginWithInstall("exchange_failed"));
  assert.deepEqual(calls, ["oauth.v2.access"]);
});

test("an install that the native client opened gives its member a team, and ends on the page that leads back to the app", async (t) => {
  const userId = await addUser(newEmail("app"));
  const cookie = await signedIn(userId);
  slackApi(t, { email: newEmail("app-slack") });
  const page = (state: string, code: string) => `/connect/done?${new URLSearchParams({ state, service: "Slack", svc: "slack", from: "app", code })}`;
  assert.equal((await finish(await start(cookie, "?from=app"), { cookie, query: { error: "access_denied" } })).path, page("failed", "denied"));
  assert.deepEqual(await teamsOf(userId), []);
  assert.equal((await finish(await start(cookie, "?from=app"), { cookie })).path, page("connected", "connected"));
  assert.deepEqual(await teamsOf(userId), [{ organizationId: (await connection())?.organizationId, role: "admin" }]);
});

test("an install from an ad's page goes on to the first update, whoever installs and whatever Slack answers", async (t) => {
  const fromAd = "?from=start";
  // Signed in with another method first: the page then adds Waka to Slack for the team they have.
  slackApi(t, { team: { id: "TADMIN", name: "Admin Workspace" } });
  const userId = await addUser(newEmail("ad-admin"));
  const teamId = await addTeam(userId);
  const cookie = await signedIn(userId, teamId);
  const denied = async () => (await finish(await start(cookie, fromAd), { cookie, query: { error: "access_denied" } })).path;
  assert.equal(await denied(), "/channels?slack=denied", "like any other install while the pages after an ad are closed");
  process.env.WAKA_FLAG_PHONE_ONBOARDING = "1";
  t.after(() => { delete process.env.WAKA_FLAG_PHONE_ONBOARDING; });
  assert.equal(await denied(), "/start?slack=denied");
  assert.equal((await finish(await start(cookie, fromAd), { cookie })).path, "/start?slack=connected");
  assert.equal((await db.query.slackConnection.findFirst({ where: { slackTeamId: "TADMIN" } }))?.organizationId, teamId);
  t.mock.restoreAll();

  slackApi(t, { email: newEmail("ad") });
  const events = captureProductEvents(t);
  assert.equal((await finish(await start("", fromAd), { query: { error: "access_denied" } })).path, "/login?next=%2Fstart&slack=denied");
  for (const name of ["waka_connection_started", "waka_connection_failed"]) {
    const event = await events.next();
    assert.deepEqual([event.event, event.properties.entry_point], [name, "start"]);
  }
  const visitor = await finish(await start("", fromAd));
  assert.equal(visitor.path, "/start?slack=connected");
  assert.ok((await readSession(visitor.sessionCookie))?.session.activeOrganizationId);
});

test("a deployment that already hosts its one team creates no account and no second team", async (t) => {
  const owner = await addUser(newEmail("only-owner"));
  await addTeam(owner);
  t.mock.property(process, "env", { ...process.env, WAKA_MULTI_TEAM: "" });
  const email = newEmail("late");
  // Other test files create teams concurrently in this database. Scope the assertion to this installation.
  const team = { ...workspace, name: `Late-${randomUUID()}` };
  const calls = slackApi(t, { email, team });
  const events = captureProductEvents(t);
  const result = await finish(await start());
  assert.equal(result.path, "/login?slack=team_limit");
  assert.equal((await events.next()).event, "waka_connection_started");
  const failure = await events.next();
  assert.equal(failure.properties.reason, "conflict");
  assert.equal(failure.options?.process_person_profile, false);
  assert.equal(result.session, undefined);
  assert.equal(calls.at(-1), "apps.uninstall xoxb-new");
  assert.equal(await userByEmail(email), undefined);
  assert.equal(await db.$count(tables.organization, eq(tables.organization.name, team.name)), 0);
  assert.equal(await connection(), undefined);
});

test("an account at its team limit is told so and stays signed in", async (t) => {
  const userId = await addUser(newEmail("limit"));
  for (let index = 0; index < 3; index++) await addTeam(userId);
  const cookie = await signedIn(userId);
  const calls = slackApi(t, { email: newEmail("limit-slack") });
  assert.equal((await finish(await start(cookie), { cookie })).path, "/channels?slack=team_limit");
  assert.equal(calls.at(-1), "apps.uninstall xoxb-new");
  assert.equal((await readSession(cookie))?.user.id, userId);
});

test("a signed-in admin whose active team has no Slack gets the console install for that team", async (t) => {
  const userId = await addUser(newEmail("console"));
  const teamId = await addTeam(userId);
  await addTeam(userId);
  const cookie = await signedIn(userId, teamId);
  const calls = slackApi(t);
  const events = captureProductEvents(t);
  const started = await start(cookie);
  const pending = JSON.parse(openChannelSecret(started.pending.slice(started.pending.indexOf("=") + 1)));
  assert.deepEqual([pending.mode, pending.organizationId, pending.userId], [undefined, teamId, userId]);
  assert.equal((await finish(started, { cookie })).path, "/channels?slack=connected");
  assert.equal((await connection())?.organizationId, teamId);
  for (const name of ["waka_connection_started", "waka_channel_connected"]) {
    const event = await events.next();
    assert.deepEqual([event.event, event.properties.entry_point], [name, "direct_install"]);
  }
  assert.deepEqual(calls, ["oauth.v2.access"], "the console install does not need the installer's Slack profile");
});

test("a signed-in account whose active team already has Slack gets a team for the new workspace", async (t) => {
  // Slack's email differs from the account's: the signed-in account decides, and nobody else is created.
  const slackEmail = newEmail("different");
  const userId = await addUser(newEmail("second-workspace"));
  const first = await addTeam(userId);
  await connect(first, userId, "xoxb-first", "TFIRST");
  const cookie = await signedIn(userId, first);
  slackApi(t, { email: slackEmail });
  const events = captureProductEvents(t);
  const result = await finish(await start(cookie), { cookie });
  assert.equal(result.path, "/channels?slack=connected");
  assert.equal(result.session, undefined, "the browser keeps its session");
  const started = await events.next();
  assert.equal(started.event, "waka_connection_started");
  assert.deepEqual(ownProperties(started), {
    source: "web", product: "waka", kind: "channel", provider_class: "slack", method: "oauth", scope: "team", entry_point: "direct_install",
  });
  const row = requireRow(await connection());
  assert.notEqual(row.organizationId, first);
  assert.equal((await readSession(cookie))?.session.activeOrganizationId, row.organizationId);
  assert.equal(await db.$count(tables.slackConnection, and(eq(tables.slackConnection.slackTeamId, "TFIRST"), eq(tables.slackConnection.organizationId, first))), 1);
  assert.equal(await userByEmail(slackEmail), undefined);
});

test("someone signed in with another address gets no second team, and nobody else's account", async (t) => {
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_PHONE_ONBOARDING: "1" });
  // As with an address that Apple made up: Slack confirms the person's own one, which has an account with a team.
  const hidden = newEmail("hidden");
  const own = newEmail("own");
  const userId = await addUser(hidden);
  const other = await addUser(own);
  const teamId = await addTeam(other);
  const cookie = await signedIn(userId);
  const calls = slackApi(t, { email: own });
  const page = (next: string) => `/onboarding/org?next=${encodeURIComponent(next)}&slack=sign_in_required`;
  for (const [query, path] of [["", page("/channels?install=slack")], ["?from=start", page("/start")], ["?from=app", "/connect/done?state=failed&service=Slack&svc=slack&from=app&code=sign_in_required"]]) {
    const result = await finish(await start(cookie, query), { cookie });
    assert.equal(result.path, path);
    assert.equal(result.session, undefined, "the browser stays with its own account");
  }
  assert.ok(calls.includes("apps.uninstall xoxb-new"));
  assert.deepEqual([await teamsOf(userId), await connection()], [[], undefined]);
  assert.deepEqual((await teamsOf(other)).map(({ organizationId }) => organizationId), [teamId]);

  // Without a team there, nothing is lost: the signed-in account gets one.
  await db.delete(tables.member).where(eq(tables.member.userId, other));
  assert.equal((await finish(await start(cookie, "?from=app"), { cookie })).path, "/connect/done?state=connected&service=Slack&svc=slack&from=app&code=connected");
  assert.equal((await teamsOf(userId)).length, 1);
  await db.delete(tables.organization).where(eq(tables.organization.id, teamId));
});

test("early access refuses a new Slack installer without leaving an account, a team or Setall in the workspace", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2020-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "", WAKA_FLAG_PHONE_ONBOARDING: "1" });
  const email = newEmail("blocked-applicant");
  const team = { id: workspace.id, name: `Blocked ${randomUUID()}` };
  const calls = slackApi(t, { email, team });
  for (const query of ["", "?from=start"]) {
    const result = await finish(await start("", query));
    assert.equal(result.path, "/apply");
    assert.equal(result.session, undefined);
    assert.equal(calls.pop(), "apps.uninstall xoxb-new");
    assert.equal(await userByEmail(email), undefined);
    assert.equal(await connection(), undefined);
    assert.equal(await db.$count(tables.organization, eq(tables.organization.name, team.name)), 0);
  }
});

test("an approval expiring during Slack sign-in leaves no new account or team", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2020-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "" });
  const email = newEmail("expiring-applicant");
  await db.insert(tables.earlyAccessApplication).values({
    email, company: "Example", role: "operations", companySize: "1-10", companyKind: "agency",
    chatApps: ["slack"], tools: ["notion"], firstTask: "Reports", locale: "en", sourcePage: "direct",
    status: "approved", reviewedAt: new Date(),
  });
  const auth = await getAuth();
  const create = auth.api.createOrganization;
  t.mock.method(auth.api, "createOrganization", async (...args: Parameters<typeof create>) => {
    await db.update(tables.earlyAccessApplication).set({ reviewedAt: new Date(Date.now() - 366 * 86_400_000) })
      .where(eq(tables.earlyAccessApplication.email, email));
    return create(...args);
  });
  slackApi(t, { email });
  const result = await finish(await start());
  assert.equal(result.path, "/apply");
  assert.equal(result.session, undefined);
  assert.equal(await userByEmail(email), undefined);
  assert.equal(await connection(), undefined);
  await db.delete(tables.earlyAccessApplication).where(eq(tables.earlyAccessApplication.email, email));
});

test("the installer sign-in is not an HTTP endpoint", async () => {
  const auth = await getAuth();
  for (const path of ["sign-in-slack-installer", "slack-installer", "signInSlackInstaller", "slack-installer/sign-in-slack-installer"]) {
    const response = await auth.handler(new Request(`${base}/api/auth/${path}`, {
      method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ provider: "slack", account: { userId: "any" } }),
    }));
    assert.equal(response.status, 404, path);
  }
});
