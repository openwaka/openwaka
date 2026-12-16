import { db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { GET as callback } from "../../app/api/discord/oauth/callback/route";
import { GET as channels, PATCH as patchChannels } from "../../app/api/orgs/[orgId]/channels/discord/channels/route";
import { GET as install } from "../../app/api/orgs/[orgId]/channels/discord/install/route";
import { GET as link, DELETE as unlink } from "../../app/api/orgs/[orgId]/channels/discord/link/route";
import { DELETE, GET } from "../../app/api/orgs/[orgId]/channels/discord/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { DEFAULT_DISCORD_CHANNEL_POLICY as defaults, resolveDiscordChannelPolicy } from "../discord-channel-policy";
import { parseDiscordChannelsPatchResponse, parseDiscordChannelsResponse } from "../discord-channels-view-model";
import {
  clearDiscordReviews, discordBindingForGuildUser, discordBindingForMember, discordBindingsForUser,
  discordConnectionForGuild, discordConnectionForOrg, invalidateDiscordConnections, removeDiscordConnection,
} from "../discord-connection";
import { parseDiscordConnection } from "../discord-connection-view";

const orgId = randomUUID();
const otherOrg = randomUUID();
const admin = randomUUID();
const member = randomUUID();
const adminId = randomUUID();
const memberId = randomUUID();
const otherId = randomUUID();
const base = "https://app.example.test";
const callbackUrl = `${base}/api/discord/oauth/callback`;
const guild = { id: "100000000000000001", name: "Primary guild" };
const otherGuild = { id: "100000000000000002", name: "Other guild" };
const discordAdmin = { id: "100000000000000003", username: "installer" };
const discordMember = { id: "100000000000000004", username: "guest" };
const channelId = "100000000000000005";
const internalId = "100000000000000006";
const role = { id: "100000000000000007", name: "Guests" };
const update = { ...defaults, channelId, allowExternalPrompt: true, allowedRoleIds: [role.id] };

function request(route: typeof GET, user: string = admin, organizationId = orgId, body?: unknown) {
  setSessionResolverForTests(async () => user);
  const init = body === undefined ? {} : { method: "PATCH", body: JSON.stringify(body) };
  return route(new Request(`${base}/api/orgs/${organizationId}/channels/discord`, init), { params: Promise.resolve({ orgId: organizationId }) });
}

const patch = (body: unknown) => request(patchChannels, admin, orgId, body);

async function start(route = install, user = admin, organizationId = orgId) {
  const response = await request(route, user, organizationId);
  assert.equal(response.status, 302);
  const url = new URL(response.headers.get("location")!);
  const setCookie = response.headers.get("set-cookie")!;
  assert.ok(setCookie);
  const cookie = setCookie.split(";")[0]!;
  return { user, url, setCookie, cookie, state: url.searchParams.get("state")! };
}

type Pending = { user: string; state: string; cookie: string };

async function finish(auth: Pending, result: string, code = "admin", extra = "") {
  setSessionResolverForTests(async () => auth.user);
  const response = await callback(new Request(`${callbackUrl}?state=${auth.state}&code=${code}${extra}`, {
    headers: { cookie: `session=unused; ${auth.cookie}` },
  }));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `${base}/channels?discord=${result}`);
  assert.match(response.headers.get("set-cookie")!, /^waka_discord_oauth=; Path=\/api\/discord\/oauth\/callback; Max-Age=0;/);
}

function discordApi(t: TestContext) {
  return t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://discord.com");
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal instanceof AbortSignal);
    const authorization = new Headers(init?.headers).get("authorization");
    switch (url.pathname) {
      case "/api/v10/oauth2/token": {
        assert.equal(init?.method, "POST");
        assert.equal(authorization, `Basic ${Buffer.from("client:secret").toString("base64")}`);
        const form = init?.body as URLSearchParams;
        const code = form.get("code");
        assert.deepEqual(Object.fromEntries(form), { grant_type: "authorization_code", code, redirect_uri: callbackUrl });
        if (code === "invalid") return Response.json({}, { status: 400 });
        if (code === "offline") throw new Error("offline");
        const selected = code === "other" ? otherGuild : code === "link" ? undefined : guild;
        return Response.json({ token_type: "Bearer", access_token: code, guild: selected });
      }
      case "/api/v10/users/@me":
        if (authorization === "Bearer missing") return Response.json({ id: "bad" });
        return Response.json(authorization === "Bearer link" ? discordMember : discordAdmin);
      case `/api/v10/guilds/${guild.id}/channels`:
        assert.equal(authorization, "Bot example");
        return Response.json([
          { id: channelId, name: "Lobby", type: 0 },
          { id: internalId, name: "Announcements", type: 5, permission_overwrites: [{ type: 0, id: guild.id, deny: "1024" }] },
          { id: "100000000000000008", name: "Voice", type: 2 },
        ]);
      case `/api/v10/guilds/${guild.id}/roles`:
        assert.equal(authorization, "Bot example");
        return Response.json([{ id: guild.id, name: "@everyone" }, role]);
      default: assert.fail("Unexpected Discord request");
    }
  });
}

before(async () => {
  Object.assign(process.env, {
    CHANNEL_SECRET_KEY: "discord-tests-only", BETTER_AUTH_URL: base, WAKA_FLAG_DISCORD_CHANNEL: "on",
    DISCORD_CLIENT_ID: " client ", DISCORD_CLIENT_SECRET: " secret ", DISCORD_PUBLIC_KEY: " key ", DISCORD_BOT_TOKEN: " example ",
  });
  delete process.env.WAKA_E2E_DISCORD_ORIGIN;
  await db.insert(tables.user).values([admin, member].map(id => ({ id, name: id, email: `${id}@example.test` })));
  await db.insert(tables.organization).values([orgId, otherOrg].map(id => ({ id, name: id, slug: id })));
  await db.insert(tables.member).values([
    { id: adminId, organizationId: orgId, userId: admin, role: "admin" },
    { id: memberId, organizationId: orgId, userId: member, role: "member" },
    { id: otherId, organizationId: otherOrg, userId: admin, role: "admin" },
  ]);
});

afterEach(async () => {
  await db.delete(tables.discordChannelPolicy).where(inArray(tables.discordChannelPolicy.organizationId, [orgId, otherOrg]));
  await db.delete(tables.discordConnection).where(inArray(tables.discordConnection.organizationId, [orgId, otherOrg]));
  await db.delete(tables.discordBinding).where(inArray(tables.discordBinding.organizationId, [orgId, otherOrg]));
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, orgId));
  invalidateDiscordConnections();
});

after(async () => {
  setSessionResolverForTests();
  await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, otherOrg]));
  await db.delete(tables.user).where(inArray(tables.user.id, [admin, member]));
  await db.$client.end();
});

test("Discord server management requires an admin and member links are personal", async () => {
  const path = `/api/orgs/${orgId}/channels/discord`;
  const status = {
    configured: true, enabled: true, connected: false, guildName: null, guildId: null, connectedAt: null, openUrl: null,
    canManage: true, installUrl: `${path}/install`, linkUrl: `${path}/link`, memberLinked: false, memberDiscordUsername: null,
  };
  assert.deepEqual(await (await request(GET)).json(), status);
  assert.deepEqual(await (await request(GET, member)).json(), { ...status, canManage: false, installUrl: null });
  for (const route of [GET, DELETE, unlink, channels, patchChannels]) {
    assert.equal((await request(route, "")).status, 401);
    assert.equal((await request(route, member, otherOrg)).status, 404);
  }
  for (const route of [DELETE, channels, patchChannels]) assert.equal((await request(route, member)).status, 403);
  assert.equal((await request(install, member)).headers.get("location"), `${base}/channels?discord=forbidden`);
  assert.equal((await request(link, member, otherOrg)).headers.get("location"), `${base}/channels?discord=forbidden`);
  assert.deepEqual(await (await request(channels)).json(), { error: "discord_not_connected" });
  assert.equal((await patch({ allowExternalChannels: true })).status, 404);
});

test("Discord gating covers both OAuth modes, callback rechecks, policy routes and deletes", async t => {
  const fetch = discordApi(t);
  const pending = await start();
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_DISCORD_CHANNEL: otherOrg });
  const status = await (await request(GET)).json();
  assert.deepEqual([status.enabled, status.installUrl, status.linkUrl], [false, null, null]);
  for (const route of [install, link]) {
    const response = await request(route);
    assert.equal(response.headers.get("location"), `${base}/channels?discord=not_configured`);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  for (const route of [channels, patchChannels, DELETE, unlink]) assert.equal((await request(route)).status, 404);
  await finish(pending, "not_configured");
  process.env.WAKA_FLAG_DISCORD_CHANNEL = orgId;
  process.env.DISCORD_PUBLIC_KEY = " ";
  assert.equal((await (await request(GET)).json()).configured, false);
  await finish(pending, "not_configured");
  assert.equal(fetch.mock.callCount(), 0);
});

test("Discord uses a sealed callback-only cookie bound to the flow, user, membership and team", async () => {
  for (const mode of ["install", "link"]) {
    const isInstall = mode === "install";
    const user = isInstall ? admin : member;
    const { url, setCookie, cookie, state } = await start(isInstall ? install : link, user);
    assert.equal(url.origin + url.pathname, "https://discord.com/oauth2/authorize");
    assert.equal(url.searchParams.get("client_id"), "client");
    assert.equal(url.searchParams.get("response_type"), "code");
    assert.equal(url.searchParams.get("redirect_uri"), callbackUrl);
    assert.equal(url.searchParams.get("scope"), isInstall ? "bot applications.commands identify" : "identify");
    assert.equal(url.searchParams.get("permissions"), isInstall ? "309237763072" : null);
    assert.match(setCookie, /; Path=\/api\/discord\/oauth\/callback; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    assert.ok(state && !cookie.includes(state));
    const pending = JSON.parse(openChannelSecret(cookie.split("=")[1]!));
    assert.deepEqual(pending, { mode, organizationId: orgId, memberId: isInstall ? adminId : memberId, userId: user, state, expiresAt: pending.expiresAt });
    assert.ok(pending.expiresAt > Date.now() && pending.expiresAt <= Date.now() + 600_000);
  }
});

test("Discord rejects stale, tampered, cross-user or demoted callbacks before exchanging credentials", async t => {
  const fetch = discordApi(t);
  const auth = await start();
  const pending = JSON.parse(openChannelSecret(auth.cookie.split("=")[1]!));
  await finish(auth, "denied", "", "&error=access_denied");
  for (const invalid of [{ state: "bad" }, { cookie: "" }, { cookie: "waka_discord_oauth=bad" }, { user: member }]) {
    await finish({ ...auth, ...invalid }, "invalid_state");
  }
  for (const invalid of [{ expiresAt: Date.now() - 1 }, { memberId: otherId }]) {
    const cookie = `waka_discord_oauth=${sealChannelSecret(JSON.stringify({ ...pending, ...invalid }))}`;
    await finish({ ...auth, cookie }, "invalid_state");
  }
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, adminId));
  try {
    await finish(auth, "forbidden");
  } finally {
    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminId));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("the callback never trusts a guild query parameter or malformed Discord response", async t => {
  discordApi(t);
  for (const code of ["", "invalid", "offline", "link", "missing"]) {
    await finish(await start(), "exchange_failed", code, `&guild_id=${otherGuild.id}`);
  }
  assert.equal(await discordConnectionForOrg(orgId), null);
  assert.equal(await discordBindingForMember(adminId), null);
});

test("a demotion during Discord's code exchange prevents the install and the personal link", async t => {
  const api = discordApi(t);
  const auth = await start();
  api.mock.mockImplementation(async (input: string | URL) => {
    if (new URL(input).pathname.endsWith("/token")) {
      await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, adminId));
      return Response.json({ token_type: "Bearer", access_token: "admin", guild });
    }
    return Response.json(discordAdmin);
  });
  try {
    await finish(auth, "forbidden");
    assert.equal(await discordConnectionForOrg(orgId), null);
    assert.equal(await discordBindingForMember(adminId), null);
  } finally {
    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminId));
  }
});

test("an install auto-links its admin, reports a conversion and cannot claim another team's guild", async t => {
  discordApi(t);
  const events = captureProductEvents(t);
  await finish(await start(), "connected", "admin", `&guild_id=${otherGuild.id}`);
  const event = await events.next();
  assert.deepEqual([event.event, event.distinct_id], ["waka_channel_connected", admin]);
  assert.deepEqual(ownProperties(event), { source: "web", product: "waka", org_id: orgId, channel: "discord" });
  const connection = await discordConnectionForGuild(guild.id);
  assert.equal(connection?.createdById, admin);
  assert.equal(connection?.organizationId, orgId);
  assert.equal((await discordBindingForGuildUser(guild.id, discordAdmin.id))?.memberId, adminId);
  const status = parseDiscordConnection(await (await request(GET)).json());
  assert.equal(status?.guildName, guild.name);
  assert.equal(status?.connectedAt, connection?.updatedAt.toISOString());
  assert.equal(status?.openUrl, `https://discord.com/channels/${guild.id}`);
  assert.equal(status?.memberDiscordUsername, discordAdmin.username);
  assert.equal((await (await request(GET, member)).json()).memberLinked, false);
  await finish(await start(install, admin, otherOrg), "guild_taken");
  assert.equal(await discordConnectionForOrg(otherOrg), null);
  assert.equal(await discordBindingForMember(otherId), null);
  await events.none();
});

test("a personal Discord link works independently across teams and unlinks only the caller", async t => {
  discordApi(t);
  await finish(await start(link, member), "linked", "link");
  await finish(await start(link), "user_taken", "link");
  assert.equal(await discordBindingForMember(adminId), null);
  const binding = await discordBindingForMember(memberId);
  assert.equal(binding?.discordUserId, discordMember.id);
  assert.equal(await discordConnectionForOrg(orgId), null);
  await finish(await start(link, admin, otherOrg), "linked", "link");
  assert.deepEqual((await discordBindingsForUser(discordMember.id)).map(row => row.memberId), [otherId, memberId]);
  assert.equal((await request(unlink, member)).status, 200);
  assert.equal(await discordBindingForMember(memberId), null);
  assert.equal((await discordBindingForMember(otherId))?.discordUserId, discordMember.id);
  await finish(await start(link, admin, otherOrg), "linked", "admin");
  assert.equal((await discordBindingForMember(otherId))?.discordUserId, discordAdmin.id);
  assert.deepEqual(await discordBindingsForUser(discordMember.id), []);
});

test("a conflicting automatic member link rolls back the installation", async t => {
  discordApi(t);
  await finish(await start(link, member), "linked");
  await finish(await start(), "user_taken");
  assert.equal(await discordConnectionForOrg(orgId), null);
  assert.equal((await discordBindingForMember(memberId))?.discordUserId, discordAdmin.id);
});

test("Discord admin updates merge detected scopes, normalized role filters, external toggle and live guild roles", async t => {
  const api = discordApi(t);
  await finish(await start(), "connected");
  const original = await discordConnectionForGuild(guild.id);
  const initial = parseDiscordChannelsResponse(await (await request(channels)).json());
  assert.ok(initial);
  assert.deepEqual(initial.roles, [role]);
  assert.equal(initial.channels.length, 2);
  assert.deepEqual(initial.channels.find(row => row.id === channelId)?.policy, defaults);
  assert.deepEqual(initial.channels.find(row => row.id === internalId)?.policy, {
    ...defaults, channelScope: "internal", threadReplyMode: "auto", newPostsMode: "auto",
  });
  for (const invalid of [{ channelId: "bad" }, { allowedRoleIds: [] }, { guildId: guild.id }]) {
    assert.equal((await patch({ updates: [{ ...update, ...invalid }] })).status, 400);
  }
  const saved = await patch({ allowExternalChannels: false, updates: [update, { ...defaults, channelId: internalId }] });
  const expected = { ...defaults, allowExternalPrompt: true, allowedRoleIds: [role.id], threadReplyMode: "auto" };
  assert.deepEqual(parseDiscordChannelsPatchResponse(await saved.json()), {
    allowExternalChannels: false, policies: { [channelId]: expected, [internalId]: defaults },
  });
  const connection = await discordConnectionForGuild(guild.id);
  assert.equal(connection?.allowExternalChannels, false);
  assert.deepEqual(connection?.updatedAt, original?.updatedAt);
  assert.deepEqual(await resolveDiscordChannelPolicy(orgId, guild.id, channelId), {
    ...expected, enabled: true, workspaceAllowExternal: false,
  });
  assert.equal((await db.query.discordChannelPolicy.findFirst({ where: { organizationId: orgId } }))?.updatedByUserId, admin);
  const merged = parseDiscordChannelsResponse(await (await request(channels)).json());
  assert.equal(merged?.allowExternalChannels, false);
  assert.deepEqual(merged?.channels.find(row => row.id === channelId)?.policy, expected);
  assert.deepEqual(merged?.channels.find(row => row.id === internalId), {
    id: internalId, name: "Announcements", detectedScope: "internal", policy: defaults,
  });
  const reset = await patch({ updates: [{ ...defaults, channelId }] });
  assert.deepEqual(await reset.json(), { allowExternalChannels: false, policies: { [channelId]: defaults } });
  api.mock.mockImplementation(async () => Response.json({}, { status: 403 }));
  assert.equal((await request(channels)).status, 502);
});

test("a policy-only patch waits on a disconnect and cannot recreate orphaned rows", async t => {
  discordApi(t);
  await finish(await start(), "connected");
  const client = await db.$client.connect();
  try {
    await client.query("BEGIN");
    const { rows: [lock] } = await client.query('DELETE FROM discord_connection WHERE "organizationId" = $1 RETURNING pg_backend_pid() AS pid', [orgId]);
    const pending = patch({ updates: [update] });
    let waiting;
    const deadline = Date.now() + 5000;
    while (!waiting && Date.now() < deadline) {
      const { rows } = await db.$client.query("SELECT query FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [lock.pid]);
      waiting = rows[0]?.query;
      if (!waiting) await delay(10);
    }
    await client.query("COMMIT");
    const response = await pending;
    assert.match(waiting ?? "", /discord_connection.*for update/i);
    assert.equal(response.status, 404);
    assert.equal(await db.$count(tables.discordChannelPolicy, eq(tables.discordChannelPolicy.organizationId, orgId)), 0);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

test("reinstall preserves policies for the same server and clears them on replacement", async t => {
  discordApi(t);
  await finish(await start(), "connected");
  await patch({ updates: [update] });
  await finish(await start(), "connected");
  assert.equal((await resolveDiscordChannelPolicy(orgId, guild.id, channelId)).allowExternalPrompt, true);
  assert.ok(await discordConnectionForGuild(guild.id));
  await finish(await start(), "connected", "other");
  assert.equal(await discordConnectionForGuild(guild.id), null);
  assert.equal((await discordConnectionForGuild(otherGuild.id))?.organizationId, orgId);
  assert.equal(await db.$count(tables.discordChannelPolicy, eq(tables.discordChannelPolicy.organizationId, orgId)), 0);
  assert.equal(await removeDiscordConnection(orgId, guild.id), false);
  assert.ok(await discordConnectionForOrg(orgId));
});

test("disconnect clears only the team's server state, leaves links intact and emits one conversion", async t => {
  discordApi(t);
  await finish(await start(), "connected");
  const events = captureProductEvents(t);
  await patch({ updates: [update] });
  assert.ok(await discordConnectionForGuild(guild.id));
  const prefixes = [
    `openwaka:discord-review:${orgId}`, `openwaka:discord-review-turn:${orgId}`,
    `openwaka:discord-review-files:${orgId}`, `openwaka:discord-review:${otherOrg}`, `other:${orgId}`,
  ];
  await db.insert(tables.chatStateCache).values(prefixes.map((keyPrefix, index) => ({
    keyPrefix, cacheKey: orgId, value: JSON.stringify({ userId: index === 0 ? member : admin }),
  })));
  const remaining = async () => (await db.query.chatStateCache.findMany({ where: { cacheKey: orgId } })).map(row => row.keyPrefix).sort();
  await clearDiscordReviews(orgId, member);
  assert.deepEqual(await remaining(), prefixes.slice(1).sort());
  const response = await request(DELETE);
  const status = parseDiscordConnection(await response.json());
  assert.equal(status?.connected, false);
  assert.equal(status?.memberLinked, true);
  assert.equal(await discordConnectionForGuild(guild.id), null);
  assert.equal(await discordBindingForGuildUser(guild.id, discordAdmin.id), null);
  assert.equal(await db.$count(tables.discordChannelPolicy, eq(tables.discordChannelPolicy.organizationId, orgId)), 0);
  assert.deepEqual(await remaining(), prefixes.slice(3).sort());
  assert.equal((await request(DELETE)).status, 200);
  assert.equal((await events.next()).event, "waka_channel_disconnected");
  await events.none();
});
