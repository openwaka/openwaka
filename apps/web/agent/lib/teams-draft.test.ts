import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import type { TeamsChannelContext, TeamsMessageActivity } from "eve/channels/teams";

import { readTeamsSettings } from "../../lib/teams-config";
import { installedTeamsHandle } from "./teams-directory";
import { reviewTeamsDraft, retryTeamsDraft, submitTeamsDraft } from "./teams-draft";
import { teamsExternalFingerprint, teamsMembership } from "./teams-member";
import { teamsChannelHost } from "./teams-history";
import { connectorFetch } from "./teams-messaging";

after(async () => { await db.$client.end(); });

async function fixture(t: TestContext, scope: "channel" | "groupChat" = "channel", threaded = true) {
  const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID(), tenantId = randomUUID();
  const connection = randomUUID(), room = "room-" + randomUUID(), dm = "direct-" + randomUUID(), botId = "bot";
  const conversationId = scope === "channel" && threaded ? room + ";messageid=root" : room;
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  const privateService = "https://smba.trafficmanager.net/amer/";
  const email = userId + "@example.test";
  const from = { id: "sender", aadObjectId: randomUUID(), tenantId, userRole: "member", email, userPrincipalName: email };
  const guest = { id: "guest", aadObjectId: randomUUID(), tenantId, userRole: "guest" };
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID(), WAKA_FLAG_TEAMS_CHANNEL: orgId,
    WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    TEAMS_TENANT_ID: tenantId, MICROSOFT_TENANT_ID: randomUUID(), BETTER_AUTH_URL: "https://example.test" });
  await db.insert(tables.user).values({ id: userId, email, emailVerified: true, name: "Planner", locale: "zh" });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await db.insert(tables.teamsConnection).values({ id: connection, organizationId: orgId, teamsTenantId: tenantId, botId, serviceUrl: privateService });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-draft:" + orgId));
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  await teamsChannelHost({ orgId, connectionId: connection, room }, { channelData: { team: { aadGroupId: randomUUID() } } });
  t.mock.method(teamsMembership, "channelMembers", async () => [
    { tenantId, aadObjectId: from.aadObjectId, roles: [] },
    { tenantId, aadObjectId: guest.aadObjectId, roles: ["guest"] },
  ]);
  const cards: { id: string; value?: { wakaDraft: string; decision: string }; preview: string }[] = [];
  // What the room reads: an approved reply, or a note that says only where the requester should look.
  const statuses: string[] = [], publicPosts: string[] = [], notes: string[] = [];
  const controls = { noDm: false, limit: false, failSecond: false };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "login.microsoftonline.com") {
      assert.equal(pathname, "/" + tenantId + "/oauth2/v2.0/token");
      return Response.json({ access_token: "fixture", expires_in: 3600 });
    }
    if (pathname.endsWith("/members/sender")) return Response.json(from);
    if (pathname.endsWith("/pagedmembers")) return Response.json({ members: [from, guest] });
    if (pathname.endsWith("/members")) return Response.json([from, guest]);
    if (pathname.endsWith("/v3/conversations")) return Response.json({ id: dm }, { status: controls.noDm ? 403 : 200 });
    const body = JSON.parse(String(init.body));
    if (pathname.includes("/" + dm + "/") && init.method === "PUT") {
      const { content } = body.attachments[0];
      statuses.push(content.body[0].inlines[0].text);
      assert.deepEqual(content.actions.map((action: { title: string }) => action.title), ["查看原会话"]);
      assert.match(content.actions[0].url, /^https:\/\/teams\.microsoft\.com\/l\/message\/.+\/root\?/);
    } else if (pathname.endsWith("/" + dm + "/activities")) {
      const content = body.attachments[0].content;
      const link = content.actions.at(-1);
      assert.equal(link.type, "Action.OpenUrl");
      const url = new URL(link.url);
      assert.equal(url.origin, "https://teams.microsoft.com");
      assert.equal(url.pathname, "/l/message/" + room + "/root");
      assert.ok(!content.body[0].inlines[0].text.includes(room));
      if (scope === "channel") {
        assert.equal(url.searchParams.get("tenantId"), tenantId);
        assert.equal(url.searchParams.get("parentMessageId"), "root");
        assert.ok(url.searchParams.get("groupId"));
      } else {
        assert.equal(url.searchParams.get("context"), '{"contextType":"chat"}');
      }
      const id = randomUUID();
      cards.push({ id, value: content.actions[0]?.data, preview: content.body[1].inlines[0].text });
      return Response.json({ id });
    } else {
      assert.equal(init.method, "POST");
      assert.equal(pathname, "/emea/v3/conversations/" + encodeURIComponent(conversationId) + "/activities/root");
      assert.deepEqual(body.conversation, { id: conversationId });
      assert.equal(body.replyToId, "root");
      if (/\[打开私聊\]/.test(body.text)) {
        notes.push(body.text);
        return Response.json({ id: randomUUID() });
      }
      publicPosts.push(body.text);
      if (controls.limit) {
        controls.limit = false;
        guest.id = "changed";
        return new Response(null, { status: 429, headers: { "retry-after": "0" } });
      }
      if (controls.failSecond && publicPosts.length === 2) return new Response(null, { status: 502 });
    }
    return Response.json({ id: randomUUID() });
  });
  const handle = (personal: boolean) => installedTeamsHandle(readTeamsSettings()!, { tenantId, serviceUrl: personal ? privateService : serviceUrl,
    conversationType: personal ? "personal" : scope, conversationId: personal ? dm : conversationId,
    replyToActivityId: personal ? null : "root", bot: { id: botId }, triggeringUser: from }, new AbortController().signal, connectorFetch);
  const teams = handle(false), direct = handle(true);
  const fingerprint = await teamsExternalFingerprint(teams, room, tenantId, botId, from, connection, orgId, userId);
  assert.ok(fingerprint);
  const attrs = { orgId, userId, memberId, teamsConnectionId: connection, teamsAddress: randomUUID(), teamsTenantId: tenantId,
    teamsUserId: from.id, teamsAadObjectId: from.aadObjectId, teamsConversationType: scope,
    teamsConversationId: conversationId, teamsReplyToId: "root", teamsExternalFingerprint: fingerprint };
  const auth = { principalType: "user", principalId: userId, authenticator: "waka-teams", attributes: attrs };
  const ctx = { teams, state: { bot: { id: botId } }, thread: { post: teams.sendActivity } } as TeamsChannelContext;
  const review = (text: string) => reviewTeamsDraft(auth, ctx, text, "session:turn");
  const activity = { id: randomUUID(), raw: { channelId: "msteams", from }, scope: "personal",
    conversation: { id: dm, conversationType: "personal" }, recipient: { id: botId }, from, tenantId, serviceUrl: privateService } as unknown as TeamsMessageActivity;
  function click(change: Partial<TeamsMessageActivity> = {}) {
    const card = cards.at(-1)!;
    return submitTeamsDraft({ ...activity, value: card.value, replyToId: card.id, ...change }, direct);
  }
  return { cards, statuses, publicPosts, notes, controls, review, activity, direct, click, from, guest, orgId };
}

test("Only the requester's bound private card can post a draft, once", async t => {
  const f = await fixture(t);
  await f.review("未公开草稿");
  assert.deepEqual(f.cards.map(card => card.preview), ["未公开草稿"]);
  await f.click({ from: { ...f.from, aadObjectId: "someone-else" } });
  await f.click({ replyToId: "another-card" });
  await f.click({ recipient: { id: "other-bot" } });
  await f.click({ conversation: { ...f.activity.conversation, id: "other-dm" } });
  assert.deepEqual(f.publicPosts, []);
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: "openwaka:teams-draft:" + f.orgId } });
  assert.ok(row && !row.value.includes("未公开草稿"));
  await Promise.all([f.click(), f.click()]);
  await f.review("未公开草稿");
  assert.deepEqual(f.publicPosts, ["未公开草稿"]);
  assert.equal(f.cards.length, 1);
  assert.deepEqual(f.statuses, ["回复已发布。"]);
  assert.equal(await f.click(), "expired", "a decided draft can be told from a click that belongs to someone else");
  assert.equal(await f.click({ from: { ...f.from, aadObjectId: "someone-else" } }), "expired");
});

test("a private draft leaves one neutral note in the external room", async t => {
  const f = await fixture(t);
  assert.equal(await f.review("confidential preview"), true);
  assert.equal(f.cards.length, 1);
  assert.equal(f.notes.length, 1);
  assert.match(f.notes[0]!, /^我私下回复你了。 \[打开私聊\]\(https:\/\/teams\.microsoft\.com\/l\/chat\/0\/0\?users=28%3A[\w-]+\)$/);
  assert.doesNotMatch(f.notes[0]!, /草稿|审核|confidential|wakaDraft/);
});

test("a room whose people changed while Setall was writing gets neither the draft nor a note", async t => {
  const f = await fixture(t);
  f.guest.id = "changed";
  assert.equal(await f.review("confidential preview"), false, "the caller still owes the requester an answer");
  assert.deepEqual([f.cards.length, f.notes.length, f.publicPosts.length], [0, 0, 0]);
});

test("approved replies preserve bare channel and group chat addresses", async t => {
  for (const scope of ["channel", "groupChat"] as const) {
    await t.test(scope, async sub => {
      const f = await fixture(sub, scope, false);
      await f.review("approved text");
      await f.click();
      assert.deepEqual(f.publicPosts, ["approved text"]);
    });
  }
});

test("a preview cannot send its card if the lease expires during the final membership read", async t => {
  const f = await fixture(t);
  const membership = teamsMembership.channelMembers;
  let now = Date.now(), reads = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(teamsMembership, "channelMembers", async (...args: Parameters<typeof membership>) => {
    // Initial admission, private chat creation, then the check immediately before sending the card.
    if (++reads === 3) now += 60_001;
    return membership(...args);
  });
  await f.review("confidential preview");
  assert.ok(reads >= 3);
  assert.equal(f.cards.length, 0);
  assert.ok(f.publicPosts.every(text => !text.includes("confidential preview")));
});

test("A blocked DM leaves a content-free room hint and a personal message recovers the draft once", async t => {
  const f = await fixture(t);
  f.controls.noDm = true;
  await f.review("confidential preview");
  assert.equal(f.cards.length, 0);
  assert.equal(f.notes.length, 1);
  assert.match(f.notes[0]!, /发一条消息来查看。 \[打开私聊\]/);
  assert.doesNotMatch(f.notes[0]!, /草稿|confidential|wakaDraft/);
  await Promise.all([retryTeamsDraft(f.activity, f.direct), retryTeamsDraft(f.activity, f.direct)]);
  assert.equal(f.cards.length, 1);
  await f.click({ value: { ...f.cards[0]?.value, decision: "reject" } });
  await f.click();
  assert.deepEqual([f.publicPosts.length, f.notes.length], [0, 1]);
  assert.deepEqual(f.statuses, ["草稿已放弃。"]);
});

test("The approved post rechecks the room after a Connector 429", async t => {
  const f = await fixture(t);
  await f.review("private review");
  f.controls.limit = true;
  await f.click();
  await f.click();
  assert.equal(f.publicPosts.length, 1);
  assert.match(f.statuses[0]!, /无法确认/);
});

test("A partially delivered draft is never replayed", async t => {
  const f = await fixture(t);
  const text = "字".repeat(6001);
  await f.review(text);
  assert.equal(f.cards.map(card => card.preview).join(""), text);
  assert.ok(f.cards.slice(0, -1).every(card => !card.value));
  f.controls.failSecond = true;
  await f.click();
  await f.click();
  assert.deepEqual(f.publicPosts.map(part => part.length), [6000, 1]);
  assert.match(f.statuses[0]!, /无法确认/);
});

test("An expired external draft cannot be posted", async t => {
  const f = await fixture(t);
  await f.review("expired");
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) })
    .where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-draft:" + f.orgId));
  await f.click();
  assert.deepEqual(f.publicPosts, []);
});

test("Disabling external permission invalidates a private approval", async t => {
  const f = await fixture(t);
  await f.review("private");
  process.env.WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS = "off";
  await f.click();
  process.env.WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS = f.orgId;
  await f.click();
  assert.deepEqual(f.publicPosts, []);
});
