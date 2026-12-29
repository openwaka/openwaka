import { db, openChannelSecret, requireRow, sealChannelSecret, SLACK_PURGE_PREFIX, tables, whereSql } from "@waka/db";

import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, afterEach, before, test, type TestContext } from "node:test";
import { greetAppHomeMessages } from "../../agent/lib/slack-follow";
import { claimSlackHomeWelcome, hydrateSlackThreadCache, muteSlackThread, slackThreadActivity, readSlackThreadCache, readWakaSlackPost, recordWakaSlackPost } from "../../agent/lib/slack-thread-cache";
import { GET as onboarding, POST as joinChannels } from "../../app/api/orgs/[orgId]/channels/slack/join/route";
import { welcomeSlackUser } from "../slack-welcome";
import { GET as install } from "../../app/api/orgs/[orgId]/channels/slack/install/route";
import { GET as channels, PATCH as patchChannels } from "../../app/api/orgs/[orgId]/channels/slack/channels/route";
import { DELETE, GET, PATCH } from "../../app/api/orgs/[orgId]/channels/slack/route";
import { GET as callback } from "../../app/api/slack/oauth/callback/route";
import { setSlackConnectCallbackDeliveryForTests, startSlackOAuth } from "./slack-oauth";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { selectableModels } from "../model-catalog";
import { setSessionResolverForTests } from "../auth/session-user";
import { invalidateSlackConnections, removeRevokedSlackConnection, resolveSlackBotToken, slackConnectionForTeam } from "../slack-connection";
import { addBusinessDaysUtc, SLACK_PURGE_BUSINESS_DAYS } from "../slack-purge";

const orgId = randomUUID();
const otherOrg = randomUUID();
const admin = randomUUID();
const member = randomUUID();
const base = "https://app.example.test";
const callbackUrl = `${base}/api/slack/oauth/callback`;
const config = { SLACK_CLIENT_ID: " local-client ", SLACK_CLIENT_SECRET: " local-secret ", SLACK_SIGNING_SECRET: " local-signing " };

function orgRequest(route: typeof GET, userId: string, organizationId = orgId) {
  setSessionResolverForTests(async () => userId);
  return route(new Request(`${base}/api/orgs/${organizationId}/channels/slack`), { params: Promise.resolve({ orgId: organizationId }) });
}

async function start(organizationId = orgId, query = "") {
  setSessionResolverForTests(async () => admin);
  const response = await install(new Request(`${base}/api/orgs/${organizationId}/channels/slack/install${query}`), { params: Promise.resolve({ orgId: organizationId }) });
  assert.equal(response.status, 302);
  const url = new URL(response.headers.get("location")!);
  const setCookie = response.headers.get("set-cookie")!;
  assert.ok(setCookie);
  const cookie = setCookie.split(";")[0]!;
  return { url, setCookie, cookie, state: url.searchParams.get("state")! };
}

async function finish({ state, cookie }: { state: string; cookie?: string }, result: string, {
  userId = admin, query = { code: "primary" } as Record<string, string>,
} = {}) {
  setSessionResolverForTests(async () => userId);
  const response = await callback(new Request(`${callbackUrl}?${new URLSearchParams({ state, ...query })}`, {
    headers: cookie ? { cookie: `session=unused; ${cookie}` } : {},
  }));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `${base}/channels?slack=${result}`);
  assert.match(response.headers.get("set-cookie")!, /^waka_slack_oauth=; Path=\/api\/slack\/oauth\/callback; Max-Age=0;/);
}

const fixture = {
  ok: true, token_type: "bot", access_token: "xoxb-primary",
  team: { id: "TPRIMARY", name: "Primary workspace" }, bot_user_id: "UBOT", app_id: "ASHARED",
};

function slackApi(t: TestContext) {
  return t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    const form = init?.body as URLSearchParams;
    switch (url.pathname) {
      case "/api/oauth.v2.access": {
        const code = form.get("code");
        if (code === "network-failure") throw new Error("network");
        if (code === "rejected") return Response.json({ ok: false, error: "invalid_code" });
        if (code === "bad-response") return Response.json({ ...fixture, token_type: "user" });
        if (code === "reinstall") return Response.json({ ...fixture, access_token: "xoxb-new" });
        if (code === "conflict") return Response.json({ ...fixture, access_token: "xoxb-conflicting" });
        if (code === "other-workspace-token") return Response.json({ ...fixture, access_token: "xoxb-other", team: { id: "TOTHER", name: "Other workspace" } });
        if (code === "other-workspace") return Response.json({ ...fixture, team: { id: "TOTHER", name: "Other workspace" } });
        return Response.json(fixture);
      }
      case "/api/conversations.list":
        return Response.json({ ok: true, channels: [
          { id: "CA", name: "partners", is_member: true, is_ext_shared: true },
          { id: "CI", name: "internal", is_member: true },
          { id: "COTHER", name: "notjoined", is_member: false },
        ] });
      case "/api/auth.revoke":
        return Response.json({ ok: true, revoked: true });
      case "/api/apps.uninstall":
        return Response.json({ ok: true });
      default:
        assert.fail("Unexpected Slack endpoint");
    }
  });
}

before(async () => {
  process.env.CHANNEL_SECRET_KEY = "slack-api-test-only-key";
  process.env.BETTER_AUTH_URL = base;
  delete process.env.WAKA_E2E_SLACK_ORIGIN;
  Object.assign(process.env, config);
  await db.insert(tables.user).values([admin, member].map((id) => ({ id, name: id, email: `${id}@example.test` })));
  await db.insert(tables.organization).values([orgId, otherOrg].map((id) => ({ id, name: id, slug: id })));
  await db.insert(tables.member).values([
    { id: randomUUID(), organizationId: orgId, userId: admin, role: "admin" },
    { id: randomUUID(), organizationId: orgId, userId: member, role: "member" },
    { id: randomUUID(), organizationId: otherOrg, userId: admin, role: "admin" },
  ]);
});

afterEach(async () => {
  await db.delete(tables.slackChannelPolicy).where(eq(tables.slackChannelPolicy.organizationId, orgId));
  await db.delete(tables.slackConnection).where(inArray(tables.slackConnection.organizationId, [orgId, otherOrg]));
  invalidateSlackConnections();
});

after(async () => {
  setSessionResolverForTests();
  await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, otherOrg]));
  await db.delete(tables.user).where(inArray(tables.user.id, [admin, member]));
  await db.$client.end();
});

test("Slack status and install require deployment credentials and reserve management for admins", async (t) => {
  const status = { allowTeamAccountsInChannels: true, allowExternalChannels: true, defaultAllowExternalPrompt: false, replyWithoutMention: false, externalPermissionsEnabled: true, configured: true, connected: false, workspaceName: null, connectedAt: null, createdBy: null, canManage: true,
    installUrl: `/api/orgs/${orgId}/channels/slack/install`, openUrl: null };
  assert.deepEqual(await (await orgRequest(GET, admin)).json(), status);
  assert.deepEqual(await (await orgRequest(GET, member)).json(), { ...status, canManage: false, installUrl: null });
  assert.equal((await orgRequest(GET, member, otherOrg)).status, 404);
  assert.equal((await orgRequest(DELETE, member)).status, 403);

  const events = captureProductEvents(t);
  const forbidden = await orgRequest(install, member);
  assert.equal(forbidden.status, 302);
  assert.equal(forbidden.headers.get("location"), `${base}/channels?slack=forbidden`);
  assert.equal(forbidden.headers.get("set-cookie"), null);

  const rejected = await events.next();
  assert.equal(rejected.event, "waka_connection_failed");
  assert.deepEqual([rejected.properties.phase, rejected.properties.reason], ["start", "forbidden"]);
  const original = await start();
  assert.equal((await events.next()).event, "waka_connection_started");
  t.after(() => Object.assign(process.env, config));
  for (const env of Object.keys(config)) {
    process.env[env] = " ";
    assert.deepEqual(await (await orgRequest(GET, admin)).json(), { ...status, configured: false, installUrl: null });
    const unconfigured = await orgRequest(install, admin);
    assert.equal(unconfigured.status, 302);
    assert.equal(unconfigured.headers.get("location"), `${base}/channels?slack=not_configured`);
    assert.equal(unconfigured.headers.get("set-cookie"), null);
    await finish(original, "not_configured");
    for (const phase of ["start", "exchange"]) {
      const event = await events.next();
      assert.equal(event.event, "waka_connection_failed");
      assert.deepEqual([event.properties.phase, event.properties.reason], [phase, "configuration"]);
    }
    Object.assign(process.env, config);
  }
});

test("unexpected start and callback failures keep the redirect and record the failing phase", async t => {
  const auth = await start();
  const events = captureProductEvents(t);
  setSessionResolverForTests(async () => { throw new Error("private failure"); });
  t.after(() => setSessionResolverForTests(undefined));
  const failed = await startSlackOAuth(new Request(base), orgId);
  assert.equal(failed.headers.get("location"), `${base}/channels?slack=exchange_failed`);
  const result = await callback(new Request(`${callbackUrl}?state=${auth.state}`, { headers: { cookie: auth.cookie } }));
  assert.equal(result.headers.get("location"), `${base}/channels?slack=exchange_failed`);
  for (const phase of ["start", "exchange"]) {
    const event = await events.next();
    assert.deepEqual([event.event, event.properties.phase, event.properties.reason], ["waka_connection_failed", phase, "provider"]);
    assert.doesNotMatch(JSON.stringify(event), /private failure/);
  }
  await events.none();
});

test("Slack install redirects with the manifest scopes and a sealed, callback-only cookie", async () => {
  const { url, state, cookie, setCookie } = await start();
  assert.equal(url.origin + url.pathname, "https://slack.com/oauth/v2/authorize");
  assert.equal(url.searchParams.get("client_id"), "local-client");
  assert.equal(url.searchParams.get("redirect_uri"), callbackUrl);
  const manifest = readFileSync(new URL("../../../../docs/deploy/slack-app-manifest.yaml", import.meta.url), "utf8");
  const scopes = manifest.match(/\n    bot:\n((?:      - [^\n]+\n)+)/)?.[1].match(/(?<=- )[^\n]+/g);
  assert.ok(scopes?.includes("channels:join"));
  assert.ok(scopes?.includes("canvases:read") && scopes.includes("canvases:write"));
  assert.ok(scopes?.includes("lists:read") && scopes.includes("lists:write"));
  assert.deepEqual(url.searchParams.get("scope")!.split(","), scopes);
  assert.match(setCookie, /; Path=\/api\/slack\/oauth\/callback; Max-Age=1800; HttpOnly; SameSite=Lax; Secure$/);
  assert.ok(state);
  assert.ok(!cookie.includes(state));
  const pending = JSON.parse(openChannelSecret(cookie.slice(cookie.indexOf("=") + 1)));
  assert.deepEqual(pending, { organizationId: orgId, userId: admin, state, expiresAt: pending.expiresAt });
  assert.ok(pending.expiresAt > Date.now());
  assert.ok(pending.expiresAt <= Date.now() + 1_800_000);
});

test("Slack deployment manifest configures Agent mode (agent_view) without legacy assistant_view", () => {
  const manifest = readFileSync(new URL("../../../../docs/deploy/slack-app-manifest.yaml", import.meta.url), "utf8");
  assert.doesNotMatch(manifest, /^\s*assistant_view:/m);
  assert.match(manifest, /\n  app_home:\n(?:    [^\n]+\n)*    agent_tasks_enabled: false\n/);
  assert.match(manifest, /\n  bot_user:\n(?:    [^\n]+\n)*    always_online: true\n/);
  const description = manifest.match(/\n  agent_view:\n    agent_description: ([^\n]+)\n/)?.[1]?.trim();
  assert.ok(description && description.length <= 300, "agent_description is required and <= 300 chars");
  const promptsBlock = manifest.match(/\n    suggested_prompts:\n((?:      (?:- title:|  message:) [^\n]+\n)+)/)?.[1] ?? "";
  const titles = promptsBlock.match(/      - title: [^\n]+/g) ?? [];
  const messages = promptsBlock.match(/        message: [^\n]+/g) ?? [];
  assert.ok(titles.length >= 1 && titles.length <= 4, "agent_view.suggested_prompts allows 1..4 entries");
  assert.equal(titles.length, messages.length);
  const events: string[] = manifest.match(/\n    bot_events:\n((?:      - [^\n]+\n)+)/)?.[1].match(/(?<=- )[^\n]+/g) ?? [];
  assert.ok(events.includes("agent_session_stopped"));
  // Slack requires a listed app with a Messages tab to welcome people who open it.
  assert.match(manifest, /\n  app_home:\n(?:    [^\n]+\n)*    messages_tab_enabled: true\n/);
  assert.ok(events.includes("app_home_opened"));
  const scopes: string[] = manifest.match(/\n    bot:\n((?:      - [^\n]+\n)+)/)?.[1].match(/(?<=- )[^\n]+/g) ?? [];
  assert.ok(scopes.includes("assistant:write"));
  assert.ok(scopes.includes("chat:write"));
  assert.ok(scopes.includes("search:read.files"));
  assert.ok(scopes.includes("search:read.public"));
  assert.ok(scopes.includes("search:read.users"));
  assert.ok(scopes.includes("reactions:read"));
  assert.ok(scopes.includes("mpim:write"));
  assert.ok(scopes.includes("reactions:write"));
});

test("Slack deployment manifest allows both the install and the sign-in redirect", () => {
  const manifest = readFileSync(new URL("../../../../docs/deploy/slack-app-manifest.yaml", import.meta.url), "utf8");
  const urls: string[] = manifest.match(/\n  redirect_urls:\n((?:    - [^\n]+\n)+)/)?.[1].match(/(?<=- )[^\n]+/g) ?? [];
  assert.deepEqual(urls.map((url) => new URL(url.replace("<your-deployment>", "app.example.test")).pathname), [
    "/api/slack/oauth/callback", // Add to Slack
    "/api/auth/callback/slack", // Sign in with Slack
  ]);
});

test("An install started on the setup page returns there, whatever the outcome", async (t) => {
  slackApi(t);
  const fromSetup = () => install(new Request(`${base}/api/orgs/${orgId}/channels/slack/install?from=setup`), { params: Promise.resolve({ orgId }) });
  setSessionResolverForTests(async () => member);
  assert.equal((await fromSetup()).headers.get("location"), `${base}/setup?slack=forbidden`);
  const { state, cookie } = await start(orgId, "?from=setup");
  for (const [query, result] of [[{ error: "access_denied" }, "denied"], [{ code: "primary" }, "connected"]] as const) {
    const response = await callback(new Request(`${callbackUrl}?${new URLSearchParams({ state, ...query })}`, { headers: { cookie } }));
    assert.equal(response.headers.get("location"), `${base}/setup?slack=${result}`);
  }
});

test("An install the native client opened signs in first and always ends with a way back to the app", async (t) => {
  slackApi(t);
  const open = () => install(new Request(`${base}/api/orgs/${orgId}/channels/slack/install?from=app`), { params: Promise.resolve({ orgId }) });
  const result = (response: Response) => {
    const url = new URL(response.headers.get("location")!);
    return [url.pathname, url.searchParams.get("state"), url.searchParams.get("code"), url.searchParams.get("from")];
  };
  setSessionResolverForTests(async () => null);
  assert.equal((await open()).headers.get("location"), `${base}/login?next=${encodeURIComponent(`/api/orgs/${orgId}/channels/slack/install?from=app`)}`);
  setSessionResolverForTests(async () => member);
  assert.deepEqual(result(await open()), ["/connect/done", "failed", "forbidden", "app"]);

  setSessionResolverForTests(async () => admin);
  const started = await open();
  const cookie = started.headers.get("set-cookie")!.split(";")[0]!;
  const state = new URL(started.headers.get("location")!).searchParams.get("state")!;
  const finishWith = (query: Record<string, string>) => callback(new Request(`${callbackUrl}?${new URLSearchParams({ state, ...query })}`, { headers: { cookie } }));
  assert.deepEqual(result(await finishWith({ error: "access_denied" })), ["/connect/done", "failed", "denied", "app"]);
  assert.deepEqual(result(await finishWith({ code: "primary" })), ["/connect/done", "connected", "connected", "app"]);
});

test("Slack starts and committed connections share the original entry point", async t => {
  slackApi(t);
  setSessionResolverForTests(async () => admin);
  setSlackConnectCallbackDeliveryForTests(async () => "delivered");
  t.after(() => setSlackConnectCallbackDeliveryForTests(null));
  const events = captureProductEvents(t);
  for (const entry of ["channels", "setup", "chat", "app"]) {
    const response = await startSlackOAuth(new Request(base), orgId, {
      fromSetup: entry === "setup", fromApp: entry === "app", connectCallbackUrl: entry === "chat" ? base + "/private-callback" : undefined,
    });
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const state = new URL(response.headers.get("location")!).searchParams.get("state")!;
    await callback(new Request(`${callbackUrl}?state=${state}&code=primary`, { headers: { cookie } }));
    for (const name of ["waka_connection_started", "waka_channel_connected"]) {
      const event = await events.next();
      assert.deepEqual([event.event, event.distinct_id, event.properties.org_id, event.properties.entry_point], [name, admin, orgId, entry]);
      assert.ok(!JSON.stringify(event).includes(state));
      assert.doesNotMatch(JSON.stringify(event), /private-callback/);
    }
  }
  await events.none();
});

test("Slack callback clears state on cancel, rejects tampering and rechecks the same admin", async (t) => {
  const fetch = slackApi(t);
  const auth = await start();
  const events = captureProductEvents(t);
  const before = Date.now();
  const pending = { state: auth.state, userId: admin, organizationId: orgId, expiresAt: before + 1_800_000 - 90_000 };
  await finish({ ...auth, cookie: `waka_slack_oauth=${sealChannelSecret(JSON.stringify(pending))}` }, "denied", { query: { error: "access_denied" } });
  const denied = await events.next();
  assert.ok(Date.parse(denied.timestamp!) >= before);
  assert.deepEqual(ownProperties(denied), {
    source: "web", product: "waka", org_id: orgId, kind: "channel", provider_class: "slack", entry_point: "channels",
    phase: "exchange", reason: "denied", duration_ms: Date.parse(denied.timestamp!) - before + 90_000,
  });
  await finish({ state: auth.state }, "invalid_state");
  await finish({ ...auth, state: "wrong" }, "invalid_state");
  await finish({ ...auth, cookie: "waka_slack_oauth=tampered" }, "invalid_state");
  const expired = { state: auth.state, userId: admin, organizationId: orgId, expiresAt: Date.now() - 1 };
  await finish({ ...auth, cookie: `waka_slack_oauth=${sealChannelSecret(JSON.stringify(expired))}` }, "invalid_state");
  await finish(auth, "invalid_state", { userId: member });
  const where = { organizationId_userId: { organizationId: orgId, userId: admin } };
  await db.update(tables.member).set({ role: "member" }).where(whereSql("member", where.organizationId_userId)).returning().then(([row]) => requireRow(row));
  try {
    await finish(auth, "forbidden");
  } finally {
    await db.update(tables.member).set({ role: "admin" }).where(whereSql("member", where.organizationId_userId)).returning().then(([row]) => requireRow(row));
  }
  assert.equal(fetch.mock.callCount(), 0);
  for (const [reason, sealed] of [
    ["invalid_state", false], ["invalid_state", true], ["invalid_state", false],
    ["expired", true], ["invalid_state", true], ["forbidden", true],
  ] as const) {
    const event = await events.next();
    assert.deepEqual([event.event, event.properties.phase, event.properties.reason], ["waka_connection_failed", "exchange", reason]);
    assert.equal(typeof event.properties.duration_ms === "number", sealed);
    if (!sealed) {
      assert.equal(event.options?.process_person_profile, false);
      assert.equal(event.properties.entry_point, undefined);
    }
  }
  await events.none();
});

test("Slack callback redirects on OAuth errors and malformed installation responses", async (t) => {
  const fetch = slackApi(t);
  const auth = await start();
  const events = captureProductEvents(t);
  await finish(auth, "exchange_failed", { query: {} });
  await finish(auth, "exchange_failed", { query: { error: "server_error" } });
  for (const code of ["rejected", "bad-response", "network-failure"]) {
    await finish(auth, "exchange_failed", { query: { code } });
  }
  for (let i = 0; i < 5; i++) assert.equal((await events.next()).properties.reason, "provider");
  await events.none();
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(await db.$count(tables.slackConnection, eq(tables.slackConnection.organizationId, orgId)), 0);
});

test("Slack installs with a sealed bot token and refreshes the cached credentials on reinstall", async (t) => {
  const fetch = slackApi(t);
  await finish(await start(), "connected");
  const [input, init] = fetch.mock.calls[0]!.arguments;
  assert.equal(String(input), "https://slack.com/api/oauth.v2.access");
  assert.equal(init?.method, "POST");
  assert.ok(init?.signal instanceof AbortSignal);
  assert.equal(new Headers(init?.headers).get("authorization"), `Basic ${Buffer.from("local-client:local-secret").toString("base64")}`);
  assert.deepEqual(Object.fromEntries(init?.body as URLSearchParams), { code: "primary", redirect_uri: callbackUrl });
  const where = { organizationId: orgId };
  const connection = await db.query.slackConnection.findFirst({ where }).then(requireRow);
  assert.equal(connection.createdById, admin);
  assert.equal(connection.botUserId, fixture.bot_user_id);
  assert.equal(connection.appId, fixture.app_id);
  assert.equal(openChannelSecret(connection.botTokenSealed), fixture.access_token);
  assert.equal(await resolveSlackBotToken({ teamId: "TPRIMARY" }), fixture.access_token);
  assert.deepEqual(await (await orgRequest(GET, member)).json(), {
    allowTeamAccountsInChannels: true, allowExternalChannels: true, defaultAllowExternalPrompt: false, replyWithoutMention: false, externalPermissionsEnabled: true, configured: true, connected: true, workspaceName: fixture.team.name,
    connectedAt: connection.updatedAt.toISOString(), createdBy: null, canManage: false, installUrl: null,
    openUrl: `https://slack.com/app_redirect?app=${fixture.app_id}&team=${fixture.team.id}`,
  });
  assert.deepEqual(await (await orgRequest(GET, admin)).json(), {
    allowTeamAccountsInChannels: true, allowExternalChannels: true, defaultAllowExternalPrompt: false, replyWithoutMention: false, externalPermissionsEnabled: true, configured: true, connected: true, workspaceName: fixture.team.name,
    connectedAt: connection.updatedAt.toISOString(), createdBy: admin, canManage: true,
    installUrl: `/api/orgs/${orgId}/channels/slack/install`,
    openUrl: `https://slack.com/app_redirect?app=${fixture.app_id}&team=${fixture.team.id}`,
  });

  await finish(await start(), "connected", { query: { code: "reinstall" } });
  assert.equal((await db.query.slackConnection.findFirst({ where }).then(requireRow)).id, connection.id);
  assert.equal(await resolveSlackBotToken({ teamId: "TPRIMARY" }), "xoxb-new");
});

test("Slack revokes a conflicting new token without storing it and accepts another workspace on the shared app", async (t) => {
  const fetch = slackApi(t);
  await finish(await start(), "connected");
  const events = captureProductEvents(t);
  await finish(await start(otherOrg), "workspace_taken", { query: { code: "conflict" } });
  assert.equal((await events.next()).event, "waka_connection_started");
  const conflict = await events.next();
  assert.deepEqual([conflict.event, conflict.properties.reason], ["waka_connection_failed", "conflict"]);
  const [input, init] = fetch.mock.calls[2]!.arguments;
  assert.equal(String(input), "https://slack.com/api/auth.revoke");
  assert.equal(init?.method, "POST");
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer xoxb-conflicting");

  await finish(await start(otherOrg), "workspace_taken");
  assert.equal(fetch.mock.callCount(), 4, "Slack may return the token the incumbent team is using");
  assert.equal(await db.$count(tables.slackConnection, eq(tables.slackConnection.organizationId, otherOrg)), 0);
  assert.equal(await resolveSlackBotToken({ teamId: "TPRIMARY" }), fixture.access_token);

  await finish(await start(otherOrg), "connected", { query: { code: "other-workspace" } });
  assert.equal(await db.$count(tables.slackConnection, eq(tables.slackConnection.appId, fixture.app_id)), 2);
});

test("connecting another workspace disconnects the previous one, and reconnecting the same one keeps its state", async t => {
  const fetch = slackApi(t);
  const uninstalls = () => fetch.mock.calls.filter(call => String(call.arguments[0]).endsWith("/apps.uninstall"))
    .map(call => new Headers(call.arguments[1]?.headers).get("authorization"));
  const policies = () => db.$count(tables.slackChannelPolicy, eq(tables.slackChannelPolicy.organizationId, orgId));
  // Started before a workspace was connected, so it may still save a different one.
  const early = await start();
  await finish(await start(), "connected");
  const first = await slackConnectionForTeam("TPRIMARY");
  assert.ok(first);
  await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false, replyWithoutMention: true, defaultAllowExternalPrompt: true }).where(eq(tables.slackConnection.id, first.id));
  await db.insert(tables.slackChannelPolicy).values({ organizationId: orgId, slackTeamId: "TPRIMARY", slackChannelId: "CONE" });
  const ts = (Date.now() / 1000).toFixed(6);
  await hydrateSlackThreadCache(first.id, "CONE", ts, [{ ts, text: "hello" }], true);
  await recordWakaSlackPost(first.id, "CONE", ts, ts);
  assert.equal(await claimSlackHomeWelcome(first.id, "UONE"), true);

  await finish(await start(), "connected", { query: { code: "reinstall" } });
  assert.deepEqual([(await slackConnectionForTeam("TPRIMARY"))?.id, (await slackConnectionForTeam("TPRIMARY"))?.replyWithoutMention], [first.id, true]);
  assert.deepEqual(uninstalls(), []);
  assert.equal(await policies(), 1);
  assert.ok(await readSlackThreadCache(first.id, "CONE", ts));
  assert.ok(await readWakaSlackPost(first.id, "CONE", ts));
  assert.equal(await claimSlackHomeWelcome(first.id, "UONE"), false);

  // Slack being unreachable must not undo the new connection.
  const respond = fetch.mock.calls.length;
  const original = globalThis.fetch;
  let savedAtUninstall: string | undefined;
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const response = await original(input, init);
    if (!String(input).endsWith("/apps.uninstall")) return response;
    savedAtUninstall = (await db.query.slackConnection.findFirst({ where: { organizationId: orgId } }))?.slackTeamId;
    throw new Error("network");
  });
  const beforeSwap = new Date();
  await finish(early, "connected", { query: { code: "other-workspace" } });
  const afterSwap = new Date();
  assert.equal(fetch.mock.callCount() - respond, 2);
  assert.deepEqual(uninstalls(), ["Bearer xoxb-new"]);
  assert.equal(savedAtUninstall, "TOTHER");
  const purges = await db.query.chatStateCache.findMany({ where: { keyPrefix: SLACK_PURGE_PREFIX, cacheKey: { like: orgId + ":%" } } });
  assert.deepEqual(purges.map(({ cacheKey }) => cacheKey), [orgId + ":TPRIMARY"]);
  assert.ok(purges[0].expiresAt! >= addBusinessDaysUtc(beforeSwap, SLACK_PURGE_BUSINESS_DAYS));
  assert.ok(purges[0].expiresAt! <= addBusinessDaysUtc(afterSwap, SLACK_PURGE_BUSINESS_DAYS));
  assert.equal(await policies(), 0);
  assert.equal(await readSlackThreadCache(first.id, "CONE", ts), null);
  assert.equal(await readWakaSlackPost(first.id, "CONE", ts), null);
  assert.equal(await slackConnectionForTeam("TPRIMARY"), null);
  const second = await slackConnectionForTeam("TOTHER");
  assert.equal(second?.allowTeamAccountsInChannels, false);
  assert.equal(second?.replyWithoutMention, false, "the switch goes with the channel policies");
  assert.equal(second?.defaultAllowExternalPrompt, false, "the external default switch resets on workspace swap");
  assert.notEqual(second?.id, first.id);
  // A delivery that was already running for the old workspace cannot write its thread back.
  await recordWakaSlackPost(first.id, "CONE", ts, ts);
  assert.equal(await readWakaSlackPost(first.id, "CONE", ts), null);
  assert.equal(await claimSlackHomeWelcome(first.id, "UONE"), false);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { cacheKey: `${first.id}:UONE` } }), undefined);
});

test("installing while connected accepts only the connected workspace and changes nothing for another one", async t => {
  const fetch = slackApi(t);
  // Nothing is connected yet, so there is no workspace to hold on to.
  const first = await start();
  assert.equal(first.url.searchParams.get("team"), null);
  await finish(first, "connected");
  const where = { organizationId: orgId };
  await db.update(tables.slackConnection).set({ replyWithoutMention: true }).where(eq(tables.slackConnection.organizationId, orgId));
  await db.insert(tables.slackChannelPolicy).values({ organizationId: orgId, slackTeamId: "TPRIMARY", slackChannelId: "CONE" });
  const before = await db.query.slackConnection.findFirst({ where }).then(requireRow);
  const policies = () => db.query.slackChannelPolicy.findMany({ where });
  const kept = await policies();

  const wrong = await start();
  assert.equal(wrong.url.searchParams.get("team"), "TPRIMARY");
  const events = captureProductEvents(t);
  const calls = fetch.mock.callCount();
  await finish(wrong, "wrong_workspace", { query: { code: "other-workspace-token" } });
  const failed = await events.next();
  assert.deepEqual([failed.event, failed.properties.reason], ["waka_connection_failed", "conflict"]);
  assert.deepEqual(await db.query.slackConnection.findFirst({ where }), before);
  assert.deepEqual(await policies(), kept);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix: SLACK_PURGE_PREFIX, cacheKey: { like: orgId + ":%" } } }), undefined, "no purge is scheduled");
  assert.deepEqual(fetch.mock.calls.slice(calls).map(call => [new URL(String(call.arguments[0])).pathname, new Headers(call.arguments[1]?.headers).get("authorization")]).slice(1),
    [["/api/apps.uninstall", "Bearer xoxb-other"]], "Waka leaves the workspace chosen by mistake, not the connected one");

  await finish(await start(), "connected", { query: { code: "reinstall" } });
  assert.equal(await resolveSlackBotToken({ teamId: "TPRIMARY" }), "xoxb-new");
  const after = await db.query.slackConnection.findFirst({ where }).then(requireRow);
  assert.deepEqual([after.id, after.replyWithoutMention], [before.id, true]);
  assert.deepEqual(await policies(), kept);
});

test("only admins can change channel account scope without changing the installation timestamp", async t => {
  slackApi(t);
  const patch = (actor: string, body: unknown) => {
    setSessionResolverForTests(async () => actor);
    return PATCH(new Request(base, { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ orgId }) });
  };
  const off = { allowTeamAccountsInChannels: false };
  assert.equal((await patch(admin, off)).status, 404);
  await finish(await start(), "connected");
  const initial = await (await orgRequest(GET, member)).json();
  assert.equal(initial.allowTeamAccountsInChannels, true);
  assert.equal((await patch(member, off)).status, 403);
  for (const body of [{}, { allowTeamAccountsInChannels: "false" }, { ...off, allowExternalChannels: false }]) {
    assert.equal((await patch(admin, body)).status, 400);
  }
  const changed = await (await patch(admin, off)).json();
  assert.equal(changed.allowTeamAccountsInChannels, false);
  assert.equal(changed.connectedAt, initial.connectedAt);
  assert.equal((await (await orgRequest(GET, member)).json()).allowTeamAccountsInChannels, false);
  assert.equal((await (await patch(admin, { allowTeamAccountsInChannels: true })).json()).allowTeamAccountsInChannels, true);
});

test("Slack disconnect deletes the row and clears the cache before attempting to uninstall", async (t) => {
  const fetch = slackApi(t);
  const events = captureProductEvents(t);
  await finish(await start(), "connected");
  assert.equal((await events.next()).event, "waka_connection_started");
  const connected = await events.next();
  assert.deepEqual([connected.event, connected.distinct_id], ["waka_channel_connected", admin]);
  assert.deepEqual(ownProperties(connected), { source: "web", product: "waka", org_id: orgId, channel: "slack", entry_point: "channels" });
  await resolveSlackBotToken({ teamId: "TPRIMARY" });
  await db.insert(tables.slackChannelPolicy).values({ organizationId: orgId, slackTeamId: "TPRIMARY", slackChannelId: "CONE" });
  const connection = await slackConnectionForTeam("TPRIMARY");
  assert.ok(connection);
  const ts = (Date.now() / 1000).toFixed(6);
  await hydrateSlackThreadCache(connection.id, "CONE", ts, [{ ts, text: "hello" }], true);
  await recordWakaSlackPost(connection.id, "CONE", ts, ts);
  assert.ok(await readWakaSlackPost(connection.id, "CONE", ts));
  assert.ok(await muteSlackThread(connection.id, "CONE", ts, ts));
  assert.equal(await slackThreadActivity(connection, "CONE", ts), "muted");
  let countAtUninstall = -1;
  let tokenAtUninstall: string | null | undefined;
  fetch.mock.mockImplementation(async () => {
    countAtUninstall = await db.$count(tables.slackConnection, eq(tables.slackConnection.organizationId, orgId));
    tokenAtUninstall = await resolveSlackBotToken({ teamId: "TPRIMARY" }).catch(() => null);
    throw new Error("network");
  });
  const response = await orgRequest(DELETE, admin);
  assert.equal(countAtUninstall, 0);
  assert.equal(await readSlackThreadCache(connection.id, "CONE", ts), null);
  assert.equal(await readWakaSlackPost(connection.id, "CONE", ts), null);
  assert.equal(await slackThreadActivity(connection, "CONE", ts), null);
  assert.equal(await muteSlackThread(connection.id, "CONE", ts, ts), false);
  assert.equal(await db.$count(tables.slackChannelPolicy, eq(tables.slackChannelPolicy.organizationId, orgId)), 0);
  assert.equal(tokenAtUninstall, null);
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.deepEqual(status, {
    allowTeamAccountsInChannels: true, allowExternalChannels: true, defaultAllowExternalPrompt: false, replyWithoutMention: false, externalPermissionsEnabled: true, configured: true, connected: false, workspaceName: null, connectedAt: null, createdBy: null, canManage: true,
    installUrl: `/api/orgs/${orgId}/channels/slack/install`, openUrl: null,
  });
  const [input, init] = fetch.mock.calls[1]!.arguments;
  assert.equal(String(input), "https://slack.com/api/apps.uninstall");
  assert.equal(init?.method, "POST");
  assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${fixture.access_token}`);
  assert.deepEqual(Object.fromEntries(init?.body as URLSearchParams), { client_id: "local-client", client_secret: "local-secret" });
  assert.deepEqual(await (await orgRequest(DELETE, admin)).json(), status);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal((await events.next()).event, "waka_channel_disconnected");
  await events.none();
});

test("Slack revoking the app reports one disconnect for whoever installed it", async (t) => {
  slackApi(t);
  await finish(await start(), "connected");
  const events = captureProductEvents(t);
  const connection = await slackConnectionForTeam("TPRIMARY");
  assert.ok(connection);
  await removeRevokedSlackConnection(connection);
  await removeRevokedSlackConnection(connection);
  const sent = await events.next();
  assert.deepEqual([sent.event, sent.distinct_id], ["waka_channel_disconnected", admin]);
  assert.deepEqual(ownProperties(sent), { source: "slack", product: "waka", org_id: orgId, channel: "slack" });
  await events.none();
});

test("Slack channel administration requires an authenticated admin, flag and installation", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "off" });
  for (const route of [channels, patchChannels]) {
    assert.equal((await orgRequest(route, "")).status, 401);
    assert.equal((await orgRequest(route, member)).status, 403);
    const hidden = await orgRequest(route, admin);
    assert.equal(hidden.status, 404);
    assert.deepEqual(await hidden.json(), { error: "not_found" });
  }
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  assert.deepEqual(await (await orgRequest(channels, admin)).json(), { error: "slack_not_connected" });
});

test("Slack admin updates validate, normalize and merge paginated joined channels", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId });
  const fetch = slackApi(t);
  await finish(await start(), "connected");
  const patch = (body: unknown) => patchChannels(new Request(base, { method: "PATCH", body: JSON.stringify(body) }),
    { params: Promise.resolve({ orgId }) });
  const update = { channelId: "CA", allowExternalPrompt: true, threadReplyMode: "preview", newPostsMode: "auto" };
  for (const invalid of [{ channelId: "D1" }, { threadReplyMode: "other" }, { newPostsMode: true }]) {
    assert.equal((await patch({ updates: [{ ...update, ...invalid }] })).status, 400);
  }
  const saved = await patch({ allowExternalChannels: false, updates: [update] });
  const normalized = { defaultModel: null, replyWithoutMention: null, allowExternalPromptOverride: true, allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto" };
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { allowExternalChannels: false, defaultAllowExternalPrompt: false, replyWithoutMention: false, policies: { CA: normalized } });
  assert.equal((await db.query.slackChannelPolicy.findFirst({ where: { organizationId: orgId } }))?.updatedByUserId, admin);
  const status = await (await orgRequest(GET, admin)).json();
  assert.equal(status.allowExternalChannels, false);
  assert.equal(status.defaultAllowExternalPrompt, false);
  assert.equal(status.externalPermissionsEnabled, true);
  let pages = 0;
  fetch.mock.mockImplementation(async (input: string | URL) => {
    assert.equal(new URL(input).pathname, "/api/conversations.list");
    const joined = { is_member: true, is_ext_shared: true };
    return Response.json({ ok: true, response_metadata: { next_cursor: "repeat" }, channels: ++pages === 1 ? [
      { ...joined, id: "CB", name: "beta" }, { id: "CHIDDEN", is_member: false },
      { id: "CI", is_member: true, name: "aaa" },
    ] : [{ ...joined, id: "CA", name: "alpha", is_private: true }] });
  });
  const response = await orgRequest(channels, admin);
  assert.equal(response.status, 200);
  assert.equal(pages, 2);
  const defaults = { defaultModel: null, replyWithoutMention: null, allowExternalPromptOverride: null, allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview" };
  assert.deepEqual(await response.json(), {
    externalPermissionsEnabled: true, catalog: selectableModels(process.env),
    workspaceName: fixture.team.name, slackTeamId: fixture.team.id, allowExternalChannels: false, defaultAllowExternalPrompt: false, replyWithoutMention: false,
    channels: [
      { id: "CA", name: "alpha", isPrivate: true, isExternal: true, policy: normalized },
      { id: "CB", name: "beta", isPrivate: false, isExternal: true, policy: defaults },
      { id: "CI", name: "aaa", isPrivate: false, isExternal: false, policy: defaults },
    ],
  });
  assert.deepEqual(await (await patch({ updates: [{ channelId: "CA", ...defaults, allowExternalPromptOverride: undefined, replyWithoutMention: undefined }] })).json(),
    { allowExternalChannels: false, defaultAllowExternalPrompt: false, replyWithoutMention: false, policies: { CA: defaults } });
  // Turning on defaultAllowExternalPrompt via PATCH applies to external rooms only and leaves internal rooms closed.
  assert.equal((await patch({ defaultAllowExternalPrompt: true })).status, 200);
  pages = 0;
  const afterDefaultOn = await (await orgRequest(channels, admin)).json();
  assert.equal(afterDefaultOn.defaultAllowExternalPrompt, true);
  assert.equal(afterDefaultOn.channels.find((c: { id: string }) => c.id === "CB").policy.allowExternalPrompt, true);
  assert.equal(afterDefaultOn.channels.find((c: { id: string }) => c.id === "CB").policy.threadReplyMode, "auto");
  assert.equal(afterDefaultOn.channels.find((c: { id: string }) => c.id === "CI").policy.allowExternalPrompt, false);
});

test("joined channel models work independently of external permissions and disappear on disconnect", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "off" });
  slackApi(t);
  await finish(await start(), "connected");
  const patch = (update: object) => patchChannels(new Request(base, { method: "PATCH", body: JSON.stringify({ updates: [update] }) }),
    { params: Promise.resolve({ orgId }) });
  const model = "google/gemini-4-neon";
  assert.equal((await patch({ channelId: "CA", threadReplyMode: "auto" })).status, 404);
  assert.equal((await patch({ channelId: "CA", defaultModel: "other/model" })).status, 400);
  assert.equal((await patch({ channelId: "COTHER", defaultModel: model })).status, 400);
  assert.equal((await patch({ channelId: "CI", replyWithoutMention: "true" })).status, 400);
  assert.deepEqual(await (await patch({ channelId: "CA", replyWithoutMention: true })).json(), { error: "internal_channel_required" });
  assert.equal((await patch({ channelId: "CI", replyWithoutMention: true })).status, 200);
  for (const channelId of ["CA", "CI"]) assert.equal((await patch({ channelId, defaultModel: model })).status, 200);
  const result = await (await orgRequest(channels, admin)).json();
  assert.equal(result.externalPermissionsEnabled, false);
  assert.equal(result.channels.find((c: { id: string }) => c.id === "CI").policy.replyWithoutMention, true);
  assert.deepEqual(result.channels.map((c: { policy: { defaultModel: string } }) => c.policy.defaultModel), [model, model]);
  process.env.WAKA_BILLING = "1";
  const free = await (await orgRequest(channels, admin)).json();
  assert.deepEqual(free.catalog.map((m: { id: string }) => m.id), ["anthropic/claude-sonnet-5.6"]);
  assert.deepEqual(free.channels.map((c: { policy: { defaultModel: string } }) => c.policy.defaultModel), [null, null]);
  const denied = await patch({ channelId: "CA", defaultModel: model });
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "paid_plan_required" });
  process.env.WAKA_BILLING = "0";
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  assert.equal((await patch({ channelId: "CI", newPostsMode: "auto" })).status, 400);
  assert.equal((await patch({ channelId: "CA", newPostsMode: "auto" })).status, 200);
  assert.equal((await patch({ channelId: "CA", defaultModel: null })).status, 200);
  const row = await db.query.slackChannelPolicy.findFirst({ where: { organizationId: orgId, slackChannelId: "CA" } });
  assert.deepEqual([row?.newPostsMode, row?.defaultModel], ["auto", null]);
  await orgRequest(DELETE, admin);
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId: orgId } }), undefined);
});

test("one switch turns on replies in all internal channels, saves only exceptions and disappears on disconnect", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "off" });
  slackApi(t);
  await finish(await start(), "connected");
  const patch = (body: object) => patchChannels(new Request(base, { method: "PATCH", body: JSON.stringify(body) }),
    { params: Promise.resolve({ orgId }) });
  const saved = async () => {
    const [connection, policy] = await Promise.all([
      db.query.slackConnection.findFirst({ where: { organizationId: orgId } }),
      db.query.slackChannelPolicy.findFirst({ where: { organizationId: orgId, slackChannelId: "CI" } }),
    ]);
    return [connection?.replyWithoutMention, policy?.replyWithoutMention];
  };
  const installedAt = (await db.query.slackConnection.findFirst({ where: { organizationId: orgId } }))?.updatedAt;
  for (const replyWithoutMention of ["true", null]) assert.equal((await patch({ replyWithoutMention })).status, 400);
  assert.equal((await patch({ updates: [{ channelId: "CI", replyWithoutMention: null }] })).status, 400);

  assert.deepEqual(await (await patch({ replyWithoutMention: true })).json(), { allowExternalChannels: true, defaultAllowExternalPrompt: false, replyWithoutMention: true, policies: {} });
  assert.deepEqual(await saved(), [true, undefined]);
  assert.deepEqual((await db.query.slackConnection.findFirst({ where: { organizationId: orgId } }))?.updatedAt, installedAt);
  const listed = await (await orgRequest(channels, admin)).json();
  assert.equal(listed.replyWithoutMention, true);
  assert.deepEqual(listed.channels.map((c: { policy: { replyWithoutMention: null } }) => c.policy.replyWithoutMention), [null, null]);

  // A different value is an exception. A value equal to the switch follows it again.
  for (const [replyWithoutMention, stored] of [[false, false], [true, null]]) {
    assert.equal((await patch({ updates: [{ channelId: "CI", replyWithoutMention }] })).status, 200);
    assert.deepEqual(await saved(), [true, stored]);
  }
  // Both in one save: the channel is compared with the new switch.
  assert.equal((await patch({ replyWithoutMention: false, updates: [{ channelId: "CI", replyWithoutMention: true }] })).status, 200);
  assert.deepEqual(await saved(), [false, true]);
  assert.deepEqual(await (await patch({ replyWithoutMention: true, updates: [{ channelId: "CA", replyWithoutMention: false }] })).json(),
    { error: "internal_channel_required" });
  assert.deepEqual(await saved(), [false, true], "a refused save changes nothing");

  assert.equal((await patch({ replyWithoutMention: true })).status, 200);
  await orgRequest(DELETE, admin);
  await finish(await start(), "connected");
  assert.deepEqual(await saved(), [false, undefined]);
});

test("Slack onboarding checks admins, filters public rooms and reports joins, stale rooms and missing scopes", async t => {
  const calls: string[] = [];
  let legacy = false;
  const room = { is_private: false, is_shared: false, is_channel: true, name: "sales", num_members: 13, topic: { value: "Orders" } };
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const op = new URL(input).pathname;
    const fields = new URLSearchParams(String(init?.body));
    if (op.endsWith("/oauth.v2.access")) return Response.json(fixture);
    if (op.endsWith("/conversations.list")) {
      assert.equal(fields.get("types"), "public_channel");
      assert.equal(fields.get("exclude_archived"), "true");
      return Response.json(fields.get("cursor") ? { ok: true, channels: [
        { ...room, id: "CEXT1", name: "partners", is_ext_shared: true },
        { ...room, id: "COLD1", name: "old", is_member: true, num_members: undefined },
        { ...room, id: "CFAIL" },
      ] } : { ok: true, response_metadata: { next_cursor: "more" }, channels: [
        { ...room, id: "CNEW1" }, { ...room, id: "CPRIV", is_private: true }, { ...room, id: "CARCH", is_archived: true },
        { ...room, id: "D1234", is_im: true }, { ...room, id: "CUNKN", is_shared: undefined },
      ] });
    }
    assert.ok(op.endsWith("/conversations.join"));
    const id = fields.get("channel")!;
    calls.push(id);
    if (legacy) return Response.json({ ok: false, error: "missing_scope" });
    return Response.json(id === "CFAIL" ? { ok: false, error: "restricted_action" }
      : id === "CEXT1" ? { ok: true, warning: "already_in_channel" } : { ok: true });
  });
  const join = (channelIds: string[]) => joinChannels(new Request(base, {
    method: "POST", body: JSON.stringify({ channelIds }),
  }), { params: Promise.resolve({ orgId }) });
  assert.equal((await orgRequest(onboarding, admin)).status, 404);
  await finish(await start(), "connected");
  assert.equal((await orgRequest(onboarding, member)).status, 403);
  assert.equal((await join(["CNEW1"])).status, 403);
  const body = await (await orgRequest(onboarding, admin)).json();
  assert.equal(body.workspaceName, fixture.team.name);
  assert.deepEqual(body.channels.map((item: { id: string }) => item.id).sort(), ["CEXT1", "CFAIL", "CNEW1", "COLD1"]);
  assert.deepEqual(body.channels.find((item: { id: string }) => item.id === "CEXT1"), {
    name: "partners", topic: "Orders", id: "CEXT1", isExternal: true, isMember: false, numMembers: 13, people: 13,
  });
  assert.equal(body.channels.find((item: { id: string }) => item.id === "COLD1").people, null, "an unknown size is not zero people");
  for (const ids of [[], ["GPRIV"], ["C12"], ["CNEW1", "CNEW1"], Array.from({ length: 51 }, (_, i) => "C1000" + i)]) {
    assert.equal((await join(ids)).status, 400);
  }
  const events = captureProductEvents(t);
  assert.deepEqual(await (await join(["CNEW1", "COLD1", "CEXT1", "CPRIV", "CFAIL"])).json(), {
    joined: ["CNEW1"], alreadyIn: ["COLD1", "CEXT1"], missingScope: false,
    failed: [{ id: "CPRIV", error: "unavailable" }, { id: "CFAIL", error: "restricted_action" }],
  });
  assert.deepEqual(calls, ["CNEW1", "CEXT1", "CFAIL"]);
  const event = await events.next();
  assert.equal(event.event, "waka_slack_channels_joined");
  assert.equal(event.properties.joined_count, 1);
  assert.equal(event.properties.failed_count, 2);
  assert.ok(!JSON.stringify(event).includes("CNEW1"));
  legacy = true;
  calls.length = 0;
  const denied = await (await join(["CNEW1", "CEXT1", "CFAIL"])).json();
  assert.equal(denied.missingScope, true);
  assert.equal(denied.installUrl, body.installUrl);
  assert.deepEqual(calls, ["CNEW1"]);
  assert.equal((await events.next()).properties.missing_scope, true);
});

test("Slack welcomes the installer once, shares deduplication with first DMs and tolerates Slack errors", { timeout: 5000 }, async t => {
  const posts: string[] = [];
  const welcome = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<void>();
  let installer = "UINSTALL";
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const op = new URL(input).pathname;
    if (op.endsWith("/oauth.v2.access")) {
      return Response.json({ ...fixture, authed_user: { id: installer } });
    }
    const fields = new URLSearchParams(String(init?.body));
    if (op.endsWith("/conversations.history")) {
      assert.equal(fields.get("inclusive"), "false");
      assert.equal(fields.get("limit"), "1");
      return Response.json({ ok: true, messages: fields.get("channel") === "DVETERAN" ? [{ ts: "1699999999.000100" }] : [] });
    }
    assert.equal(op, "/api/chat.postMessage");
    const recipient = fields.get("channel")!;
    posts.push(recipient);
    if (recipient === "UBROKEN") {
      failed.resolve();
      throw new Error("offline");
    }
    if (recipient === "UINSTALL") {
      assert.match(fields.get("text")!, /Primary workspace/);
      welcome.resolve();
    }
    return Response.json({ ok: true });
  });
  await finish(await start(), "connected");
  await welcome.promise;
  await finish(await start(), "connected");
  const connection = await slackConnectionForTeam("TPRIMARY");
  assert.ok(connection);
  await welcomeSlackUser(connection, installer, admin, "first_dm", { channelId: "DINSTALL", beforeTs: "1700000001.000100" });
  await welcomeSlackUser(connection, "UVETERAN", member, "first_dm", { channelId: "DVETERAN", beforeTs: "1700000001.000100" });
  await Promise.all([1, 2].map(() => welcomeSlackUser(connection, "UTEAMMATE", member, "first_dm", { channelId: "DNEW", beforeTs: "1700000001.000100" })));
  installer = "UBROKEN";
  await finish(await start(), "connected");
  await failed.promise;
  assert.deepEqual(posts, ["UINSTALL", "UTEAMMATE", "UBROKEN"]);
});

test("Slack sends one welcome between the install, a first DM and the Messages tab, and the tab makes up for a failed one", { timeout: 5000 }, async t => {
  const posts: string[] = [];
  const history = new Map<string, object[]>();
  let failPosts = false;
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const op = url.pathname.slice("/api/".length);
    if (op === "oauth.v2.access") return Response.json(fixture);
    const fields = new URLSearchParams([...url.searchParams, ...new URLSearchParams(String(init?.body ?? ""))]);
    const user = fields.get("user");
    if (op === "users.info") return Response.json({ ok: true, user: { id: user, team_id: "TPRIMARY", is_restricted: false, profile: {} } });
    if (op === "conversations.history") return Response.json({ ok: true, messages: history.get(fields.get("channel")!) ?? [] });
    assert.equal(op, "chat.postMessage");
    if (failPosts) return Response.json({ ok: false, error: "internal_error" });
    posts.push(fields.get("channel")!);
    return Response.json({ ok: true, channel: fields.get("channel"), ts: "1700000002.000100", message: { text: fields.get("text") } });
  });
  await finish(await start(), "connected");
  const app = await slackConnectionForTeam("TPRIMARY");
  assert.ok(app);
  const firstDm = (user: string) => welcomeSlackUser(app, user, member, "first_dm", { channelId: "D" + user, beforeTs: "1700000001.000100" });
  const openTab = (user: string) => greetAppHomeMessages(app, "D" + user, user);

  // The installer's DM came first: opening the tab adds nothing, even before Slack's history shows it.
  await welcomeSlackUser(app, "UDUPINSTALL", admin, "install");
  await openTab("UDUPINSTALL");
  assert.deepEqual(posts.splice(0), ["UDUPINSTALL"]);
  // The tab came first: a first DM, or reconnecting Slack to grant a new scope, adds nothing.
  await openTab("UDUPTAB");
  await firstDm("UDUPTAB");
  await openTab("UDUPADMIN");
  await welcomeSlackUser(app, "UDUPADMIN", admin, "install");
  assert.deepEqual(posts.splice(0), ["DUDUPTAB", "DUDUPADMIN"]);
  // Opening the tab and writing at the same time.
  await Promise.all([openTab("UDUPRACE"), firstDm("UDUPRACE")]);
  assert.equal(posts.splice(0).length, 1);

  // Slack refused the installer's DM. The tab welcomes them later, once.
  failPosts = true;
  await welcomeSlackUser(app, "UDUPFAILED", admin, "install");
  failPosts = false;
  await openTab("UDUPFAILED");
  await openTab("UDUPFAILED");
  await firstDm("UDUPFAILED");
  assert.deepEqual(posts, ["DUDUPFAILED"]);
});
