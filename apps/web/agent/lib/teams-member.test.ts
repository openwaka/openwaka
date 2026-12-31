import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { and, eq, inArray } from "drizzle-orm";
import type { TeamsHandle, TeamsMessageActivity } from "eve/channels/teams";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { bindTeams, setTeamsAccess, teamsStatus } from "../../lib/api/teams-connection";
import { admitTeamsMessage, teamsExternalFingerprint, teamsMembership, teamsRoster, teamsSender } from "./teams-member";
import { recordTeamsPost, teamsFollowEnabled } from "./teams-history";
import { teamsMessaging } from "./teams-messaging";

after(async () => { await db.$client.end(); });

test("Teams verifies the sender and audience before matching or creating a member", async t => {
  const org = randomUUID();
  const tenant = randomUUID();
  const owner = randomUUID();
  const email = owner + "@example.test";
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID(), WAKA_FLAG_TEAMS_CHANNEL: org });
  const users = [owner];
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + org));
    await db.delete(tables.organization).where(eq(tables.organization.id, org));
    await db.delete(tables.user).where(inArray(tables.user.id, users));
  });
  await db.insert(tables.organization).values({ id: org, name: org, slug: org, replyLanguage: "zh" });
  await db.insert(tables.user).values({ id: owner, name: "Admin", email, emailVerified: true });
  await db.insert(tables.member).values({ id: owner, userId: owner, organizationId: org, role: "admin" });
  assert.equal(await bindTeams({ organizationId: org, tenantId: tenant, userId: owner }), "connected");
  const { connectionId } = await teamsStatus(org, true);
  assert.ok(connectionId);
  const alice = { id: "alice", tenantId: tenant, aadObjectId: randomUUID(), userRole: "user", name: "Alice" };
  const admin = { ...alice, id: "admin", aadObjectId: randomUUID(), email, userPrincipalName: email };
  const guest = { ...admin, id: "guest", aadObjectId: randomUUID(), userRole: "guest" };
  const outside = { ...admin, id: "away", aadObjectId: randomUUID(), tenantId: randomUUID() };
  const team = { aadGroupId: randomUUID() };
  let roster = [alice, admin];
  t.mock.method(teamsMembership, "channelMembers", async () =>
    roster.map(p => ({ tenantId: p.tenantId, aadObjectId: p.aadObjectId, roles: [] })));
  const notices: string[] = [];
  const messages: string[] = [];
  const profiles = [alice, admin, guest, outside];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (init.method === "GET") {
      if (path.endsWith("/pagedmembers")) return Response.json({ members: roster });
      const user = profiles.find(p => path.endsWith("/members/" + p.id));
      return user ? Response.json(user) : new Response(null, { status: 404 });
    }
    notices.push(JSON.parse(String(init.body)).text);
    return Response.json({ id: randomUUID() });
  });
  const channel = teamsMessaging({ credentials: { webhookVerifier: () => true, tokenProvider: () => "fixture" } });
  const route = channel.routes[0]!;
  assert.ok(route.transport !== "websocket");
  let serviceUrl = "https://smba.trafficmanager.net/emea/";
  let waiting = false;
  const events = captureProductEvents(t);
  async function message(from: typeof alice, room = "room", type = "channel", follow = false, text = "hello", sent = Date.now()) {
    const pending: Promise<unknown>[] = [];
    await route.handler(new Request("https://example.test/eve/v1/teams", {
      method: "POST",
      body: JSON.stringify({
        id: randomUUID(), from, serviceUrl, channelId: "msteams", type: "message",
        recipient: { id: "bot" }, timestamp: new Date(sent).toISOString(), text: follow ? text : "<at>Bot</at> " + text,
        conversation: { id: room, conversationType: type, tenantId: tenant },
        ...(type === "channel" && { channelData: { team } }),
        entities: follow ? [] : [{ type: "mention", mentioned: { id: "bot" }, text: "<at>Bot</at>" }],
      }),
    }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      resolveSession: async () => waiting ? {
        async *stream() { yield { type: "interaction.opened", data: { interactionId: "approval" } }; },
      } : undefined,
      from: () => ({
        async send(_text: unknown, options: { auth: { principalId: string } }) {
          messages.push(options.auth.principalId);
        },
      }),
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
  }
  await recordTeamsPost({ orgId: org, connectionId, room: "room" }, "root");
  const follow = (sender: typeof alice) => message(sender, "room;messageid=root", "channel", true);
  await follow(alice);
  await follow(guest);
  waiting = true;
  await follow(admin);
  assert.equal(messages.length, 0);
  assert.equal(notices.length, 0);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, org)), 1);
  waiting = false;
  await follow(admin);
  assert.deepEqual(messages, [owner]);
  messages.length = 0;
  await message(admin, "dm", "personal");
  assert.deepEqual(messages, [owner]);
  await Promise.all([message(alice), message(alice)]);
  assert.equal(messages.length, 3);
  assert.equal(messages[1], messages[2]);
  users.push(messages[1]!);
  const beforeCommands = messages.length;
  const room = "room;messageid=root";
  const sent = Date.now();
  const command = (sender: typeof alice, enabled: boolean, at: number) =>
    message(sender, room, "channel", false, enabled ? "follow-ups on" : "follow-ups off", at);
  await command(admin, false, sent);
  await follow(admin);
  await command(alice, true, sent + 1);
  await follow(admin);
  assert.equal(messages.length, beforeCommands);
  assert.deepEqual(notices.splice(0), ["此频道已关闭免提及追问。", "只有 Setall 团队管理员可以更改追问设置。"]);
  const event = await events.next();
  assert.equal(event.event, "waka_channel_policy_changed");
  assert.deepEqual(ownProperties(event), { product: "waka", source: "agent", org_id: org,
    channel: "teams", policy_kind: "follow_ups", enabled: false });
  await message(admin, room);
  await recordTeamsPost({ orgId: org, connectionId, room: "other" }, "root");
  await message(admin, "other;messageid=root", "channel", true);
  await command(admin, true, sent + 2);
  await command(admin, false, sent); // Delayed redelivery of the original command.
  await follow(admin);
  assert.deepEqual(messages.splice(beforeCommands), [owner, owner, owner]);
  assert.deepEqual(notices.splice(0), ["此频道已开启免提及追问。"]);
  assert.equal((await events.next()).properties.enabled, true);
  await events.none();
  const row = await db.query.user.findFirst({ where: { id: messages[1]! } });
  assert.match(row!.email, /@teams\.invalid$/);
  assert.equal(row!.emailVerified, false);
  const link = await db.query.teamsConnection.findFirst({ where: { organizationId: org } });
  assert.equal(link?.botId, "bot");
  assert.equal(link?.serviceUrl, serviceUrl);
  await message(guest);
  await message(outside);
  await message({ ...alice, aadObjectId: randomUUID() });
  roster = [alice, outside];
  await message(alice);
  assert.equal(messages.length, 3);
  assert.equal(notices.length, 2, "one for everyone Teams did not confirm, one for the verified colleague");
  assert.match(notices[0]!, /团队管理员/);
  assert.match(notices[1]!, /^这个会话里有外部人员/);
  await db.delete(tables.member).where(eq(tables.member.userId, row!.id));
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: org, email: row!.email });
  serviceUrl = "https://smba.trafficmanager.net/amer/";
  await message(alice, "direct", "personal");
  const afterDenial = await db.query.teamsConnection.findFirst({ where: { organizationId: org } });
  assert.equal(afterDenial?.serviceUrl, link?.serviceUrl);
  assert.equal(afterDenial?.updatedAt.getTime(), link?.updatedAt.getTime());
  assert.equal(messages.length, 3);
  assert.equal(notices.length, 3);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, org)), 1);
  await db.delete(tables.member).where(eq(tables.member.id, owner));
  admin.email = admin.userPrincipalName = randomUUID() + "@example.test";
  await message(admin, "private", "personal");
  assert.equal(messages.length, 3);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, org)), 0);
  await db.insert(tables.member).values({ id: owner, userId: owner, organizationId: org, role: "member" });
  admin.email = admin.userPrincipalName = email;
  await message(admin, "private", "personal");
  assert.equal(messages.length, 4);
  const afterReadmission = await db.query.teamsConnection.findFirst({ where: { organizationId: org } });
  assert.equal(afterReadmission?.serviceUrl, serviceUrl);
  process.env.WAKA_FLAG_TEAMS_CHANNEL = "0";
  await message(admin, "private", "personal");
  assert.equal(messages.length, 4);
});

test("external mentions require a known audience and an existing internal member throughout review", async t => {
  const orgId = randomUUID(), connectionId = randomUUID(), tenant = randomUUID(), userId = randomUUID();
  const email = userId + "@example.test", botId = "bot", room = "shared";
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID(), WAKA_FLAG_TEAMS_CHANNEL: orgId, WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS: orgId,
    TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(), BETTER_AUTH_URL: "https://example.test" });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email, emailVerified: true });
  await db.insert(tables.member).values({ id: userId, userId, organizationId: orgId, role: "member" });
  await db.insert(tables.teamsConnection).values({ id: connectionId, teamsTenantId: tenant, organizationId: orgId });
  const team = { aadGroupId: randomUUID() };
  const person = { id: "alice", tenantId: tenant, aadObjectId: randomUUID(), userRole: "user", email, userPrincipalName: email };
  const guest = { id: "guest", tenantId: tenant, aadObjectId: randomUUID(), userRole: "guest" };
  let roster: unknown = [person, guest];
  const graphMember = { tenantId: tenant, aadObjectId: person.aadObjectId, roles: [] as string[] };
  const graphGuest = { tenantId: tenant, aadObjectId: guest.aadObjectId, roles: ["guest"] };
  let graphRoster = [graphMember, graphGuest];
  const graph = t.mock.method(teamsMembership, "channelMembers", async (tenantId: string, teamId: string, channelId: string) => {
    assert.deepEqual([tenantId, teamId, channelId], [tenant, team.aadGroupId, room]);
    return graphRoster;
  });
  let sender = person;
  const target = { conversationType: "channel", replyToActivityId: "root",
    request: async (path: string) => ({ ok: true, body: path.includes("/pagedmembers?") ? { members: roster } : sender }),
  } as unknown as TeamsHandle;
  const activity = { type: "message", scope: "channel", text: "draft", id: "root", tenantId: tenant,
    conversation: { id: room }, isBotMentioned: true, attachments: [], mentions: [], recipient: { id: botId },
    from: person, raw: { channelData: { team, channel: { id: room } } }, channelData: {}, serviceUrl: "https://smba.trafficmanager.net/emea/",
  } satisfies TeamsMessageActivity;
  const notices: string[] = [];
  const admit = (changes: Partial<TeamsMessageActivity> = {}, stopping = false) =>
    admitTeamsMessage({ ...activity, ...changes }, target, async text => { notices.push(text); }, stopping);
  const fingerprint = (user = userId) => teamsExternalFingerprint(target, room, tenant, botId, person, connectionId, orgId, user);
  assert.equal(await admit({ raw: {} }), null);
  assert.equal(graph.mock.callCount(), 0);
  const admitted = await admit();
  const first = admitted?.auth.attributes.teamsExternalFingerprint;
  assert.match(first!, /^[a-f0-9]{64}$/);
  assert.equal(admitted?.context, undefined);
  assert.equal(await admit({ text: "follow-ups off", raw: { ...activity.raw, timestamp: new Date().toISOString() } }), null);
  assert.equal(await teamsFollowEnabled({ orgId, connectionId, room }), true);
  assert.equal(await fingerprint(), first);
  assert.equal(await fingerprint(randomUUID()), null);
  const { aadObjectId: objectId, ...listedPerson } = person;
  roster = [guest, { ...listedPerson, objectId }];
  assert.equal(await fingerprint(), first);
  roster = [guest, { ...person, objectId }];
  assert.equal(await fingerprint(), first);
  assert.equal(await admit({ raw: { channelData: { team, channel: { id: "another-room" } } } }), null);
  const replacement = randomUUID();
  roster = [person, { ...guest, aadObjectId: replacement }];
  assert.equal(await fingerprint(), null);
  graphRoster = [graphMember, { ...graphGuest, aadObjectId: replacement }];
  const changed = await fingerprint();
  assert.ok(changed);
  assert.notEqual(changed, first);

  const otherTenant = randomUUID();
  roster = [person, { ...guest, tenantId: otherTenant, userRole: "user" }];
  graphRoster = [graphMember, { ...graphGuest, tenantId: otherTenant, roles: [] }];
  assert.ok(await fingerprint());
  roster = [person, { ...guest, userRole: "member", userPrincipalName: "other#EXT#@test" }];
  graphRoster = [graphMember, graphGuest];
  assert.ok(await fingerprint());
  roster = [person, { id: "anonymous", role: "anonymous" }];
  assert.equal(await fingerprint(), null);

  roster = [person, guest];
  for (const invalid of [
    [graphMember], [graphGuest],
    [graphMember, graphGuest, { ...graphGuest, aadObjectId: randomUUID() }],
    [graphMember, { ...graphGuest, tenantId: otherTenant }],
    [graphMember, { ...graphGuest, roles: [] }],
    [{ ...graphMember, roles: ["guest"] }, graphGuest],
  ]) {
    graphRoster = invalid;
    assert.equal(await admit(), null);
    assert.equal(await fingerprint(), null);
  }
  graphRoster = [graphMember, graphGuest];
  // Other tests use the same notice prefix. Reset only this room's member and guest limits.
  const keys = [person.id, null].map(id => createHash("sha256").update(JSON.stringify([connectionId, room, id])).digest("hex"));
  const resetNotices = async () => {
    await db.delete(tables.chatStateCache).where(and(
      eq(tables.chatStateCache.keyPrefix, "openwaka:teams-refusal"),
      inArray(tables.chatStateCache.cacheKey, keys),
    ));
  };
  t.after(resetNotices);
  // The first notice to a person holds back the others for 10 minutes.
  const refused = async (changes: Partial<TeamsMessageActivity>, stopping = false) => {
    await resetNotices();
    notices.length = 0;
    for (let times = 0; times < 2; times++) assert.equal(await admit(changes, stopping), null);
    return notices.splice(0);
  };
  const [textOnly, ...repeated] = await refused({ text: " help " });
  assert.match(textOnly!, /^People from outside your organization are in this conversation, so I can only answer written questions here\..+\[Open private chat\]\(https:\/\/teams\.microsoft\.com\/l\/chat\//);
  assert.deepEqual(repeated, []);
  assert.deepEqual(await refused({ attachments: [{ contentType: "image/png" }] }), [textOnly]);
  assert.deepEqual(await refused({ text: "" }), [textOnly]);
  assert.deepEqual(await refused({ text: "!stop" }, true), [textOnly]);
  // An outsider, or someone Teams did not confirm, learns nothing about the room.
  sender = guest as typeof person;
  const general = await refused({ from: guest, attachments: [{ contentType: "image/png" }] });
  assert.equal(general.length, 1);
  assert.doesNotMatch(general[0]!, /outside|\]\(/);
  sender = person;
  assert.deepEqual(await refused({ isBotMentioned: false }), []);
  assert.deepEqual(await refused({ isBotMentioned: false, text: "!stop" }, true), []);
  assert.equal(await admit({ raw: { from: { ...person, tenantId: "elsewhere" } } }), null);
  sender = { ...person, email: "new@example.test", userPrincipalName: "new@example.test" };
  assert.equal(await fingerprint(), null);
  assert.equal(await admit(), null);
  sender = person;
  for (const invalid of [null, [guest], [person, { id: "unknown" }], [person, person, guest],
    [person, { ...guest, objectId: "different" }],
    [{ ...person, aadObjectId: "wrong" }, guest], [{ ...person, userRole: "guest" }, guest]]) {
    roster = invalid;
    assert.equal(await fingerprint(), null);
    assert.equal(await admit(), null);
  }
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, orgId)), 1);
  roster = [{ ...listedPerson, objectId }];
  graphRoster = [graphMember];
  assert.equal((await admit())?.memberId, userId);
  assert.equal(await fingerprint(), null);
  assert.equal((await admit())?.auth.attributes.teamsExternalFingerprint, undefined);
  for (const name of ["type", "membershipType"]) {
    assert.ok((await admit({ raw: { channelData: { team, channel: { [name]: "shared" } } } }))?.auth.attributes.teamsExternalFingerprint);
  }
  assert.ok(await fingerprint());
  assert.equal(await teamsSender(activity, target, tenant), null);
  assert.equal(await teamsRoster(target, room, tenant, botId), null);
  assert.ok((await admit())?.auth.attributes.teamsExternalFingerprint);
  process.env.WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS = "0";
  const [closed] = await refused({});
  assert.match(closed!, /^People from outside your organization are in this conversation, so I can’t answer here\..+\[Open private chat\]/);
  // The access list still decides first, and an external room never names an admin.
  await db.insert(tables.teamsAccessEntry).values({ connectionId, email, access: "block" });
  assert.deepEqual(await refused({}), general);
});

test("Teams auto-join is rechecked after directory lookup and only controls new memberships", async t => {
  const orgId = randomUUID(), tenant = randomUUID(), adminId = randomUUID(), connectionId = randomUUID();
  const email = adminId + "@example.test";
  const users: string[] = [adminId];
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: orgId });
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, users));
  });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.user).values({ id: adminId, name: "Admin", email, emailVerified: true });
  await db.insert(tables.member).values({ id: adminId, userId: adminId, organizationId: orgId, role: "admin" });
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenant });
  const actor = { organizationId: orgId, userId: adminId };
  const set = (enabled: boolean) => setTeamsAccess(actor, connectionId, { allowAutoJoin: enabled });
  assert.equal((await teamsStatus(orgId, true)).allowAutoJoin, true);
  assert.equal(await setTeamsAccess({ ...actor, userId: randomUUID() }, connectionId, { allowAutoJoin: false }), "forbidden");
  assert.equal(await setTeamsAccess(actor, randomUUID(), { allowAutoJoin: false }), "stale");
  // External rooms cannot use connections until an admin allows it. The setting shows only where external rooms are offered.
  const external = async () => (({ externalRooms, allowExternalConnections, allowAutoJoin }) =>
    [externalRooms, allowExternalConnections, allowAutoJoin])(await teamsStatus(orgId, true));
  assert.deepEqual(await external(), [false, false, true]);
  assert.equal(await setTeamsAccess({ ...actor, userId: randomUUID() }, connectionId, { allowExternalConnections: true }), "forbidden");
  assert.equal(await setTeamsAccess(actor, connectionId, { allowExternalConnections: true }), "ok");
  assert.deepEqual(await external(), [false, true, true]);
  const person = { id: "employee", aadObjectId: randomUUID(), userRole: "member", tenantId: tenant, name: "Admin" };
  let disable = true;
  const admit = async (from: typeof person & { email?: string; userPrincipalName?: string }) => {
    const target = { conversationType: "personal", request: async () => {
      // The handler has already read the installation, but has not taken the enrollment lock.
      if (disable) {
        assert.equal(await set(false), "ok");
        disable = false;
      }
      return { ok: true, body: from };
    } } as unknown as TeamsHandle;
    return admitTeamsMessage({
      id: randomUUID(), scope: "personal", type: "message", text: "hello", tenantId: tenant,
      conversation: { id: "dm" }, from, recipient: { id: "bot" }, serviceUrl: "https://smba.trafficmanager.net/emea/",
      raw: { from }, channelData: {}, isBotMentioned: false, mentions: [], attachments: [],
    }, target, async () => {});
  };
  assert.equal(await admit(person), null);
  assert.equal((await teamsStatus(orgId, true)).allowAutoJoin, false);
  assert.equal(await admit({ ...person, email, userPrincipalName: "mismatch@example.test" }), null);
  for (const id of ["first", "second"]) {
    const result = await admit({ ...person, id, aadObjectId: randomUUID(), email, userPrincipalName: email.toUpperCase() });
    assert.equal(result?.auth.principalId, adminId);
  }
  const count = () => db.$count(tables.member, eq(tables.member.organizationId, orgId));
  assert.equal(await count(), 1);
  assert.equal(await set(true), "ok");
  const created = await admit(person);
  assert.ok(created && created.auth.principalId !== adminId);
  users.push(created.auth.principalId);
  assert.equal(await set(false), "ok");
  assert.equal((await admit(person))?.memberId, created.memberId);
  assert.equal(await count(), 2);
});
