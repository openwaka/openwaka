import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { createReminder, db, ensureChat, sealChannelSecret, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";

import { runtimeCapabilities } from "./runtime-capabilities";
import { teamsChannelHost } from "./teams-history";
import { teamsMembership } from "./teams-member";
import { memoryGrant } from "./memory-scope";
import { memberAuth } from "./whatsapp-auth";

const team = "TMEMORY";
const orgId = randomUUID();
const userId = randomUUID();
const memberId = `m-${orgId}-${userId}`;
const email = `${userId}@example.test`;
const identity = { orgId, userId, memberId };

before(async () => {
  process.env.CHANNEL_SECRET_KEY = "memory-scope-test-encryption-key";
  process.env.WAKA_LOCAL_BLOB_DIR = "/tmp/memory-scope-test";
  await makeTestOrg(orgId);
  await db.insert(tables.user).values({ id: userId, name: "Member", email, emailVerified: true });
  await makeTestMember(orgId, userId);
  await db.insert(tables.slackConnection).values({ organizationId: orgId, slackTeamId: team,
    slackTeamName: "Test workspace", appId: "AMEMORY", botUserId: "UBOT", botTokenSealed: sealChannelSecret("xoxb-test") });
});

after(async () => {
  await dropTestOrgs([orgId]);
  await dropTestUsers([userId]);
  await db.$client.end();
});

for (const channel of ["CPUBLIC", "CPRIVATE", "GMPIM"]) {
  test(`Slack organization memory checks all listeners in ${channel} for interactive and scheduled runs`, async t => {
    const thread = channel + ":123.456";
    const chat = await ensureChat({ organizationId: orgId, platform: "slack", chatType: "group", channelId: thread, threadRootId: memberId });
    const turnId = randomUUID();
    const segmentId = randomUUID();
    const common = { organizationId: orgId, chatId: chat.id, turnId, parts: [] };
    await db.insert(tables.message).values([
      { ...common, id: turnId, role: "user", createdByUserId: userId },
      { ...common, id: segmentId, role: "assistant", status: "unknown" },
    ]);

    let listener: Record<string, unknown>;
    let failedOperation: string | undefined;
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
      const operation = String(url).split("/").at(-1);
      if (operation === failedOperation) {
        if (operation === "users.list") throw new TypeError("network unavailable");
        return Response.json({ ok: false, error: "missing_scope" });
      }
      const sender = { id: "USENDER", team_id: team, is_restricted: false, profile: { email } };
      switch (operation) {
        case "users.info":
        case "users.lookupByEmail": return Response.json({ ok: true, user: sender });
        case "conversations.info": return Response.json({ ok: true, channel: { id: channel, is_member: true, is_shared: false,
          is_channel: channel !== "GMPIM", is_private: channel === "CPRIVATE", is_mpim: channel === "GMPIM" } });
        case "conversations.members": return Response.json({ ok: true, members: ["UBOT", "USENDER", "ULISTENER"] });
        case "users.list": return Response.json({ ok: true, members: [sender, { id: "ULISTENER", team_id: team, ...listener }] });
        default: throw new Error("Unexpected Slack operation: " + operation);
      }
    });

    for (const scheduled of [false, true]) {
      const principal = scheduled
        ? memberAuth("waka-slack", identity, { slackTeamId: team, threadId: thread, scheduledOccurrenceId: "occ",
          scheduledSegmentId: segmentId, slackUserId: "ULISTENER" }) // Scheduled turns have no verified inbound sender.
        : memberAuth("waka-slack", identity, { slackTeamId: team, slackThreadId: thread, slackUserId: "USENDER" });
      const auth = { current: principal };
      const signal = new AbortController().signal;
      listener = { is_restricted: false };
      failedOperation = undefined;
      assert.deepEqual(await memoryGrant("organization", auth, signal), { scope: [orgId], writable: !scheduled && channel === "CPUBLIC" });
      for (const guest of [{ is_restricted: true }, { is_restricted: false, is_ultra_restricted: true }, { is_restricted: false, is_external: true }]) {
        listener = guest;
        assert.equal(await memoryGrant("organization", auth, signal, true), undefined);
        const nextTurn = new AbortController().signal;
        assert.equal(await memoryGrant("organization", auth, nextTurn), undefined);
        assert.deepEqual(await memoryGrant("channel", auth, nextTurn), { scope: [orgId, "slack", team, channel], writable: !scheduled });
        assert.equal(await memoryGrant("personal", auth, nextTurn), undefined);
      }
      listener = { is_restricted: false };
      for (const operation of ["conversations.members", "users.list"]) {
        failedOperation = operation;
        assert.equal(await memoryGrant("organization", auth, new AbortController().signal), undefined, operation);
      }
      for (const fresh of [false, true]) {
        await assert.rejects(memoryGrant("organization", auth, AbortSignal.abort(), fresh), { name: "AbortError" });
      }
    }
  });
}

test("each of a member's web conversations has their memory, and nobody else's has it", async () => {
  const job = randomUUID().replaceAll("-", "").slice(0, 24);
  const personal = (thread: string) => memoryGrant("personal", { current: memberAuth("waka-web", identity, { webThreadId: thread }) }, new AbortController().signal);
  for (const thread of [webThreadId(memberId), webThreadId(memberId, job)]) {
    assert.deepEqual(await personal(thread), { scope: [orgId, memberId], writable: true }, thread);
  }
  for (const thread of [webThreadId("m-other", job), webThreadId(memberId, "other"), webThreadId(memberId, `${job}:x`), `web:x:${memberId}:${job}`]) {
    assert.equal(await personal(thread), undefined, thread);
  }
});

test("a task discussion has the same memory as the creator's own web goal, and none for another member", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_UNIFIED_GOALS: orgId });
  const peer = await makeTestUser();
  await makeTestMember(orgId, peer);
  t.after(() => dropTestUsers([peer]));
  const chat = await ensureChat({ organizationId: orgId, platform: "web", chatType: "p2p", channelId: webThreadId(memberId), threadRootId: memberId });
  const task = await createReminder({ organizationId: orgId, chatId: chat.id, createdByUserId: userId, title: "Weather",
    instruction: "Forecast", visibility: "org", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 480, weekdays: [1] } });
  const grants = async (member: { orgId: string; userId: string; memberId: string }, thread: string, fresh: boolean) => {
    const auth = { current: memberAuth("waka-web", member, { webThreadId: thread }) };
    const signal = new AbortController().signal;
    return Promise.all((["organization", "personal", "channel", "task"] as const).map(slot => memoryGrant(slot, auth, signal, fresh)));
  };
  const other = { orgId, userId: peer, memberId: `m-${orgId}-${peer}` };
  const discussion = webThreadId(memberId, "discuss-" + task.id);
  for (const fresh of [false, true]) {
    const goal = await grants(identity, webThreadId(memberId, "goal-" + randomUUID()), fresh);
    assert.deepEqual(goal, [{ scope: [orgId], writable: true }, { scope: [orgId, memberId], writable: true }, undefined, undefined]);
    assert.deepEqual(await grants(identity, discussion, fresh), goal);
    for (const address of [discussion, webThreadId(other.memberId, "discuss-" + task.id)]) {
      assert.deepEqual(await grants(other, address, fresh), Array(4).fill(undefined));
    }
  }
});

test("Teams memory rechecks the directory and never brings personal facts into a room", async t => {
  const teamsConnectionId = randomUUID(), teamsTenantId = randomUUID();
  const teamsUserId = "teams-user", teamsAadObjectId = randomUUID();
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: orgId, OOMOL_PERSONAL_API_KEY: "",
    TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(), BETTER_AUTH_URL: "https://example.test" });
  await db.insert(tables.teamsConnection).values({ id: teamsConnectionId, organizationId: orgId,
    teamsTenantId, serviceUrl, botId: "bot" });
  const sender = { id: teamsUserId, tenantId: teamsTenantId, aadObjectId: teamsAadObjectId,
    userRole: "user", userPrincipalName: email, email };
  const host = randomUUID();
  await teamsChannelHost({ orgId, connectionId: teamsConnectionId, room: "project" }, { channelData: { team: { aadGroupId: host } } });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
  });
  let permitted = true, later = 0;
  const clock = Date.now;
  t.mock.method(Date, "now", () => clock() + later);
  t.mock.method(teamsMembership, "channelMembers", async (tenant: string, teamId: string, channel: string) => {
    assert.deepEqual([tenant, teamId, channel], [teamsTenantId, host, "project"]);
    if (!permitted) throw new Error("Forbidden");
    return [{ tenantId: teamsTenantId, aadObjectId: teamsAadObjectId, roles: [] }];
  });
  let outside = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (new URL(url).hostname === "login.microsoftonline.com") {
      return Response.json({ access_token: "fixture", expires_in: 3600 });
    }
    if (!url.startsWith(serviceUrl)) throw new Error("Unexpected service");
    if (url.endsWith("/members/" + teamsUserId)) return Response.json(sender);
    const roster = outside ? [sender, { ...sender, id: "other", tenantId: "outside" }] : [sender];
    if (new URL(url).pathname.endsWith("/pagedmembers")) return Response.json({ members: roster });
    if (url.endsWith("/members")) return Response.json(roster);
    throw new Error("Unexpected directory request");
  });
  const auth = (teamsConversationType: string, teamsConversationId: string) => ({
    current: memberAuth("waka-teams", identity, { teamsConnectionId, teamsTenantId, teamsUserId, teamsAadObjectId,
      teamsConversationType, teamsConversationId,
      teamsReplyToId: teamsConversationType === "personal" ? "" : teamsConversationId.split(";messageid=")[1] ?? "root" }),
  });
  const signal = new AbortController().signal;
  const dm = auth("personal", "dm"), room = auth("channel", "project;messageid=one");
  assert.deepEqual(await memoryGrant("personal", dm, signal), { scope: [orgId, memberId], writable: true });
  assert.equal(await memoryGrant("personal", room, signal), undefined);
  assert.equal(await memoryGrant("personal", auth("unknown", "project"), signal), undefined);
  assert.deepEqual(await memoryGrant("organization", room, signal), { scope: [orgId], writable: false });
  const capabilities = await runtimeCapabilities(room, signal);
  assert.equal(capabilities.channel, "teams");
  assert.ok("teams" in capabilities.chatApps);
  assert.deepEqual(capabilities.chatApps.teams, { configured: true, connected: true });
  assert.equal(capabilities.files?.send, true);
  assert.equal((await runtimeCapabilities(dm, signal)).files?.send, true);
  assert.deepEqual(capabilities.connectors, { status: "unavailable", reason: "not_configured" });
  const expected = { scope: [orgId, "teams", teamsTenantId, "project"], writable: true };
  assert.deepEqual(await memoryGrant("channel", room, signal), expected);
  assert.deepEqual(await memoryGrant("channel", auth("channel", "project;messageid=two"), signal), expected);
  assert.deepEqual((await memoryGrant("channel", auth("groupChat", "other"), signal))?.scope,
    [orgId, "teams", teamsTenantId, "other"]);
  const segment = { current: memberAuth("waka-teams", identity, { ...dm.current.attributes, scheduledSegmentId: "segment" }) };
  assert.equal(await memoryGrant("personal", segment, signal), undefined);
  const chats = await db.query.chat.findMany({ where: { organizationId: orgId, platform: "teams" } });
  assert.equal(chats.length, 2);
  assert.ok(chats.some(chat => chat.channelId === JSON.stringify([teamsTenantId, "project"]) && chat.threadRootId === teamsConnectionId));
  permitted = false;
  assert.equal(await memoryGrant("channel", room, signal, true), undefined);
  assert.deepEqual((await memoryGrant("organization", room, new AbortController().signal))?.scope, [orgId], "recall shares a recent check");
  later += 60_001;
  assert.equal(await memoryGrant("organization", room, new AbortController().signal), undefined);
  permitted = true;
  outside = true;
  later += 60_001;
  assert.equal((await runtimeCapabilities(room, signal)).files, undefined);
  assert.equal(await memoryGrant("channel", room, signal, true), undefined);
  assert.equal(await memoryGrant("organization", room, new AbortController().signal), undefined);
  outside = false;
  const placeholder = createHash("sha256").update(JSON.stringify([teamsTenantId, teamsAadObjectId])).digest("hex") + "@teams.invalid";
  await db.update(tables.user).set({ email: placeholder, emailVerified: false }).where(eq(tables.user.id, userId));
  assert.equal(await memoryGrant("personal", dm, signal, true), undefined);
  assert.deepEqual((await memoryGrant("organization", dm, signal, true))?.scope, [orgId]);
  assert.deepEqual(await memoryGrant("channel", room, signal, true), expected);
  await db.update(tables.user).set({ email, emailVerified: true }).where(eq(tables.user.id, userId));
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, teamsConnectionId));
  await db.insert(tables.teamsConnection).values({ organizationId: orgId, teamsTenantId, serviceUrl, botId: "bot" });
  assert.equal(await memoryGrant("personal", dm, signal, true), undefined);
  assert.equal(await memoryGrant("channel", room, signal, true), undefined);
});
