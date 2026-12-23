import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { disconnectTeams, teamsStatus } from "../../lib/api/teams-connection";
import { SUPPORT_EMAIL } from "../../lib/support-email";
import { teamsMessaging } from "./teams-messaging";

const UNLINKED = "openwaka:teams-unlinked";

after(async () => { await db.$client.end(); });

type Person = { id: string; aadObjectId?: string; tenantId?: string; userRole?: string; role?: string; name?: string };

/** Signed activities for one Microsoft tenant, with Bot Connector answered locally. */
function fixture(t: TestContext, env: Record<string, string>) {
  const tenant = randomUUID(), appId = randomUUID();
  t.mock.property(process, "env", {
    ...process.env, CHANNEL_SECRET_KEY: randomUUID(), BETTER_AUTH_URL: "https://waka.example.test",
    TEAMS_APP_ID: appId, TEAMS_APP_PASSWORD: randomUUID(), TEAMS_TENANT_ID: "", TEAMS_ALLOWED_TENANTS: "", ...env,
  });
  const bot = { id: "28:" + appId };
  const alice = { id: "alice", aadObjectId: randomUUID(), tenantId: tenant, userRole: "user", name: "Alice" };
  const guest = { ...alice, id: "guest", aadObjectId: randomUUID(), userRole: "guest" };
  const state = { roster: [alice] as Person[], status: 200, reads: 0, turns: 0 };
  const posts: { path: string; text: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = decodeURIComponent(new URL(url).pathname);
    if (init.method === "GET") {
      state.reads++;
      if (path.endsWith("/pagedmembers")) return Response.json({ members: state.roster });
      if (path.endsWith("/members")) return Response.json(state.roster);
      const person = [alice, guest].find(entry => path.endsWith("/members/" + entry.id));
      return person ? Response.json(person) : new Response(null, { status: 404 });
    }
    posts.push({ path, text: JSON.parse(String(init.body)).text });
    return Response.json({ id: randomUUID() }, { status: state.status });
  });
  const route = teamsMessaging({ credentials: { webhookVerifier: () => true, tokenProvider: () => "fixture" } }).routes[0]!;
  assert.ok(route.transport !== "websocket");
  async function send(activity: Record<string, unknown>) {
    const pending: Promise<unknown>[] = [];
    await route.handler(new Request("https://waka.example.test/eve/v1/teams", {
      method: "POST", body: JSON.stringify({
        id: randomUUID(), from: { id: alice.id, aadObjectId: alice.aadObjectId }, recipient: bot, channelId: "msteams",
        serviceUrl: "https://smba.trafficmanager.net/emea/", timestamp: new Date().toISOString(), ...activity,
      }),
    }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      resolveSession: async () => undefined,
      from: () => ({ async send() { state.turns++; } }),
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
  }
  const conversation = (id: string, conversationType: string) => ({ id, conversationType, tenantId: tenant });
  const install = (room = "dm", extra: Record<string, unknown> = {}, type = "personal") => send({
    type: "installationUpdate", action: "add", conversation: conversation(room, type), channelData: { tenant: { id: tenant } }, ...extra,
  });
  const say = (room: string, extra: Record<string, unknown> = {}, type = "personal") => send({
    type: "message", text: type === "personal" ? "hello" : "<at>Waka</at> hello", conversation: conversation(room, type),
    entities: type === "personal" ? [] : [{ type: "mention", mentioned: bot, text: "<at>Waka</at>" }],
    channelData: { tenant: { id: tenant }, ...(type === "channel" && { team: { aadGroupId: randomUUID() } }) }, ...extra,
  });
  return { tenant, appId, bot, alice, guest, state, posts, install, say };
}

async function linkedTeam(t: TestContext, orgId: string, tenant: string, replyLanguage: string) {
  const admin = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId, replyLanguage });
  await db.insert(tables.user).values({ id: admin, name: "Admin", email: admin + "@example.test", emailVerified: true });
  await db.insert(tables.member).values({ id: admin, userId: admin, organizationId: orgId, role: "admin" });
  await db.insert(tables.teamsConnection).values({ organizationId: orgId, teamsTenantId: tenant });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-notice:" + orgId));
    const members = await db.select({ id: tables.member.userId }).from(tables.member).where(eq(tables.member.organizationId, orgId));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, members.map(member => member.id)));
  });
  return { organizationId: orgId, userId: admin };
}

test("A personal install is welcomed once, in the team's language, without a member or a model turn", async t => {
  const orgId = randomUUID();
  const f = fixture(t, { WAKA_FLAG_TEAMS_CHANNEL: orgId });
  const actor = await linkedTeam(t, orgId, f.tenant, "de");
  const events = captureProductEvents(t);
  const installed = async () => (await teamsStatus(orgId, true)).installed;
  assert.equal(await installed(), false);

  // Teams also reports the added bot as a conversation update, which does not say whether the install was automatic.
  await f.install("dm", { type: "conversationUpdate", action: undefined, membersAdded: [f.bot] });
  await f.install("dm", { action: "upgrade" });
  await f.install("dm", { action: "remove" });
  await f.install("dm", { from: { id: f.guest.id, aadObjectId: f.guest.aadObjectId } });
  assert.equal(f.posts.length, 0);
  assert.equal(await installed(), false, "nothing verified yet");

  await Promise.all([f.install(), f.install()]);
  assert.equal(f.posts.length, 1);
  assert.match(f.posts[0]!.path, /\/dm\/activities$/);
  const { text } = f.posts[0]!;
  assert.match(text, /^Hallo, ich bin Waka/);
  assert.deepEqual(text.match(/^\d\. /gm), ["1. ", "2. ", "3. "]);
  assert.ok(text.includes(SUPPORT_EMAIL), "the AI notice comes with the first message");
  assert.equal(await installed(), true);
  const event = await events.next();
  assert.equal(event.event, "waka_channel_welcome_sent");
  assert.deepEqual(ownProperties(event), { product: "waka", source: "agent", org_id: orgId, channel: "teams", trigger: "install", outcome: "success" });

  await f.install("dm", { action: "remove" });
  await f.install();
  assert.equal(f.posts.length, 1, "a reinstall is not welcomed again");
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, orgId)), 1);
  assert.equal(f.state.turns, 0);
  await events.none();

  for (const [locale, greeting] of [["en", /Hi, I’m Waka/], ["zh", /我是 Waka/], ["pt-BR", /sou a Waka/]] as const) {
    await db.update(tables.organization).set({ replyLanguage: locale }).where(eq(tables.organization.id, orgId));
    await f.install("dm-" + locale);
    assert.match(f.posts.at(-1)!.text, greeting);
    assert.equal(f.posts.at(-1)!.text.match(/^\d\. /gm)?.length, 3);
    await events.next();
  }

  // An uncertain or failed send is reported and never repeated.
  f.state.status = 500;
  await f.install("dm-failed");
  assert.equal((await events.next()).properties.outcome, "failed");
  f.state.status = 200;
  const sent = f.posts.length;
  await f.install("dm-failed");
  assert.equal(f.posts.length, sent);

  const { connectionId } = await teamsStatus(orgId, true);
  assert.equal(await disconnectTeams(actor, connectionId!), "removed");
  await f.install("dm-after-disconnect");
  assert.equal(f.posts.length, sent);
  await events.next();
  await events.none();
});

test("Someone who may not use Waka is not welcomed until they can, but their install is confirmed", async t => {
  const orgId = randomUUID();
  const f = fixture(t, { WAKA_FLAG_TEAMS_CHANNEL: orgId });
  await linkedTeam(t, orgId, f.tenant, "en");
  const autoJoin = (allowAutoJoin: boolean) => db.update(tables.teamsConnection).set({ allowAutoJoin })
    .where(eq(tables.teamsConnection.organizationId, orgId));
  await autoJoin(false);
  await f.install();
  assert.equal(f.posts.length, 0);
  assert.equal((await teamsStatus(orgId, true)).installed, true);

  await autoJoin(true);
  await f.install();
  assert.match(f.posts[0]!.text, /Hi, I’m Waka/);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, orgId)), 1, "the welcome adds nobody");
  await f.say("dm");
  assert.equal(f.state.turns, 1);

  // A member keeps the welcome with automatic joining off. A removed one does not.
  await autoJoin(false);
  await f.install("dm-member");
  assert.match(f.posts.at(-1)!.text, /Hi, I’m Waka/);
  const sent = f.posts.length;
  const joined = await db.query.member.findFirst({ where: { organizationId: orgId, role: "member" }, with: { user: true } });
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: orgId, email: joined!.user.email });
  await db.delete(tables.member).where(eq(tables.member.id, joined!.id));
  await autoJoin(true);
  await f.install("dm-removed");
  assert.equal(f.posts.length, sent);
  await db.delete(tables.user).where(eq(tables.user.id, joined!.userId));
});

test("The Teams access lists decide who is welcomed", async t => {
  const orgId = randomUUID();
  const f = fixture(t, { WAKA_FLAG_TEAMS_CHANNEL: orgId });
  await linkedTeam(t, orgId, f.tenant, "en");
  const email = f.alice.aadObjectId + "@example.test";
  Object.assign(f.alice, { email, userPrincipalName: email });
  const { connectionId } = await teamsStatus(orgId, true);
  const entry = tables.teamsAccessEntry;
  const list = async (address: string, access: "allow" | "block") => {
    await db.delete(entry).where(eq(entry.connectionId, connectionId!));
    await db.insert(entry).values({ connectionId: connectionId!, email: address, access });
  };

  await list(email, "block");
  await f.install();
  await list("someone-else@example.test", "allow");
  await f.install();
  assert.equal(f.posts.length, 0);
  assert.equal((await teamsStatus(orgId, true)).installed, true);

  // An allowed person may join even with automatic joining off, so they are welcomed too.
  await db.update(tables.teamsConnection).set({ allowAutoJoin: false }).where(eq(tables.teamsConnection.id, connectionId!));
  await list(email, "allow");
  await f.install();
  assert.equal(f.posts.length, 1);
  assert.match(f.posts[0]!.text, /Hi, I’m Waka/);
});

test("A background install confirms the installation silently and leaves the first answer's AI notice in place", async t => {
  const orgId = randomUUID();
  const f = fixture(t, { WAKA_FLAG_TEAMS_CHANNEL: orgId });
  await linkedTeam(t, orgId, f.tenant, "en");
  const background = { channelData: { tenant: { id: f.tenant }, settings: { backgroundInstall: true } } };
  const prefix = eq(tables.chatStateCache.keyPrefix, "openwaka:teams-notice:" + orgId);
  for (const room of ["dm1", "dm2", "dm3"]) {
    await f.install(room, background);
    await f.install(room, { type: "conversationUpdate", membersAdded: [f.bot] });
  }
  assert.equal(f.posts.length, 0);
  assert.equal((await teamsStatus(orgId, false)).installed, true);
  assert.equal(await db.$count(tables.chatStateCache, prefix), 1, "one marker for the organization, not one per employee");

  // Group and channel installs keep their own rule: only the verified conversation update greets the room.
  await f.install("group", {}, "groupChat");
  assert.equal(f.posts.length, 0);
  await f.install("group", { type: "conversationUpdate", membersAdded: [f.bot] }, "groupChat");
  assert.match(f.posts.at(-1)!.text, /Mention @Waka here/);
  assert.equal(f.posts.length, 1);

  process.env.WAKA_FLAG_TEAMS_CHANNEL = "0";
  await f.install("dm4");
  assert.equal(f.posts.length, 1);
});

test("An unlinked organization gets one bounded pointer to setup and nothing is stored about the message", async t => {
  const f = fixture(t, { WAKA_FLAG_TEAMS_CHANNEL: "1" });
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, UNLINKED));
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, UNLINKED)));
  const rows = () => db.select().from(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, UNLINKED));

  await Promise.all([f.say("dm"), f.say("dm")]);
  assert.equal(f.posts.length, 1);
  assert.match(f.posts[0]!.text, /isn’t connected to Waka yet/);
  assert.ok(f.posts[0]!.text.includes("https://waka.example.test/setup?app=teams"));
  assert.equal(JSON.stringify(await rows()).includes("hello"), false);
  assert.equal(JSON.stringify(await rows()).includes(f.tenant), false);
  for (const [locale, copy] of [["zh-CN", /还没有连接/], ["pt-PT", /ainda não está conectada/], ["de-AT", /noch nicht mit Waka verbunden/], ["fr-FR", /isn’t connected/]] as const) {
    await f.say("dm-" + locale, { locale });
    assert.match(f.posts.at(-1)!.text, copy);
  }
  await f.say("room;messageid=a", {}, "channel");
  await f.say("room;messageid=b", {}, "channel");
  await f.say("group", {}, "groupChat");
  assert.equal(f.posts.length, 7, "one per room, however many threads mention Waka");

  // Never: unmentioned room messages, !stop, guests, outside accounts, rooms with outsiders, shared channels.
  const quiet = f.posts.length;
  await f.say("ambient", { entities: [], text: "lunch?" }, "groupChat");
  await f.say("stop", { text: "!stop" });
  await f.say("guest", { from: { id: f.guest.id, aadObjectId: f.guest.aadObjectId } });
  const reads = f.state.reads;
  await f.say("federated", { from: { id: "alice", aadObjectId: f.alice.aadObjectId, tenantId: randomUUID() } });
  await f.say("shared", { channelData: { tenant: { id: f.tenant }, channel: { id: "shared", type: "shared" } } }, "channel");
  assert.equal(f.state.reads, reads, "known outsiders need no directory lookup");
  f.state.roster = [f.alice, f.guest];
  await f.say("with-guest", {}, "groupChat");
  await f.say("channel-with-guest", {}, "channel");
  f.state.roster = [f.alice];
  assert.equal(f.posts.length, quiet);

  // A tenant that opens many conversations is capped in messages, directory reads and rows.
  for (let index = 0; index < 25; index++) await f.say("flood-" + index);
  assert.equal((await rows()).length, 20);
  assert.ok(f.posts.length <= 20);
  const capped = { posts: f.posts.length, reads: f.state.reads };
  await f.say("one-more");
  assert.deepEqual({ posts: f.posts.length, reads: f.state.reads }, capped);

  // Expired rows are removed, then the room can be answered again.
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.keyPrefix, UNLINKED));
  await f.say("dm");
  assert.equal(f.posts.length, capped.posts + 1);
  assert.equal((await rows()).length, 1);
  assert.equal(f.state.turns, 0);
});

test("An allowed organization outside the bot's own one is pointed to setup until its team links it", async t => {
  const f = fixture(t, { WAKA_FLAG_TEAMS_CHANNEL: "1", TEAMS_TENANT_ID: randomUUID() });
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, UNLINKED)));
  process.env.TEAMS_ALLOWED_TENANTS = [process.env.TEAMS_TENANT_ID, f.tenant.toUpperCase()].join(",");
  await f.say("dm");
  assert.equal(f.posts.length, 1);
  const [home, partner] = [randomUUID(), randomUUID()];
  await linkedTeam(t, home, process.env.TEAMS_TENANT_ID!, "en");
  await linkedTeam(t, partner, f.tenant, "en");
  await f.say("dm");
  assert.equal(f.state.turns, 1);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, partner)), 2, "the sender joins their own organization's team");
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, home)), 1, "and no other");
});

test("The unlinked reply stays off where a new team could not connect, and linked tenants are unchanged", async t => {
  const orgId = randomUUID();
  const f = fixture(t, { WAKA_FLAG_TEAMS_CHANNEL: "0" });
  await f.say("dm");
  process.env.WAKA_FLAG_TEAMS_CHANNEL = orgId;
  await f.say("dm");
  process.env.WAKA_FLAG_TEAMS_CHANNEL = "1";
  process.env.TEAMS_TENANT_ID = randomUUID();
  await f.say("dm");
  process.env.TEAMS_ALLOWED_TENANTS = [randomUUID(), randomUUID()].join(",");
  await f.say("dm");
  process.env.TEAMS_ALLOWED_TENANTS = "";
  process.env.TEAMS_TENANT_ID = "";
  delete process.env.TEAMS_APP_PASSWORD;
  await f.say("dm");
  assert.equal(f.posts.length, 0);
  assert.equal(f.state.reads, 0);

  await linkedTeam(t, orgId, f.tenant, "en");
  await f.say("dm");
  assert.equal(f.state.turns, 1);
  assert.equal(f.posts.length, 0);
  assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, UNLINKED)), 0);
  process.env.WAKA_FLAG_TEAMS_CHANNEL = "0";
  await f.say("dm");
  assert.equal(f.posts.length, 0, "a linked team with Teams turned off stays silent");
});
