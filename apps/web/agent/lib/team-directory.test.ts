import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, sealChannelSecret, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import teamMembers from "../tools/team_members";
import { setTeamsFollow, teamsChannelHost } from "./teams-history";
import { isPublicToolName } from "./agent-telemetry";
import { linkifySlackMarkdown } from "./slack-markdown";
import { placeholderEmail } from "./slack-member";
import { slackWorkspace } from "./slack-room-fixture";
import { slackChannelMentionLookup, slackMentionLookup } from "./team-directory";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const evaluate = dynamicEvaluate(teamMembers);
after(() => db.$client.end());

function context(current: ReturnType<typeof memberAuth>) {
  return { session: { auth: { current } }, abortSignal: new AbortController().signal };
}

function mockList(t: TestContext, list: (fields: URLSearchParams) => Response | Promise<Response>) {
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/api/users.list") return list(new URLSearchParams(String(init?.body)));
    return fetch(input, init);
  });
}

test("internal chats find team members and previously unseen Slack colleagues without exposing placeholders or guests", async t => {
  const workspace = await slackWorkspace(t);
  const { orgId, userId, makeContext } = workspace;
  const team = makeContext("CPUBLIC").channel.metadata.teamId;
  const web = context(memberAuth("waka-web", workspace));
  const users = [
    { id: randomUUID(), name: "Slack teammate", email: placeholderEmail(team, "UHASH"), emailVerified: false },
    { id: randomUUID(), name: "Mobile teammate", email: randomUUID() + "@whatsapp.invalid", emailVerified: true },
    { id: randomUUID(), name: "Unverified", email: randomUUID() + "@example.test", emailVerified: false },
  ];
  await db.insert(tables.user).values(users);
  t.after(() => dropTestUsers(users.map(user => user.id)));
  for (const user of users) await makeTestMember(orgId, user.id);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, workspace.memberId));
  const full = { team_id: team, is_restricted: false };
  const excluded = [
    { deleted: true }, { is_bot: true }, { is_app_user: true }, { is_external: true }, { is_stranger: true },
    { is_restricted: true }, { is_restricted: undefined }, { is_ultra_restricted: true }, { team_id: "TOTHER" },
  ];
  mockList(t, () => Response.json({ ok: true, members: [
    { ...full, id: "ULISTENER", name: "studio", profile: { real_name: "Design Lead", display_name: "Designer", email: "design@example.test" } },
    { ...full, id: "USENDER", profile: { email: userId.toUpperCase() + "@EXAMPLE.TEST", display_name: "Owner" } },
    { ...full, id: "UHASH", real_name: "Planning Lead", profile: { email: "planning@example.test" } },
    { ...full, id: "UOTHER", name: "Another", profile: { email: users[2].email } },
    ...excluded.map((flags, i) => ({ ...full, id: "UOMIT" + i, ...flags })),
  ] }));
  assert.ok(isPublicToolName("list_team_members"));
  for (const ctx of [web, ...["CPUBLIC", "CPRIVATE", "GGROUP", "DDIRECT"].map(makeContext)]) {
    const { list_team_members: tool } = await evaluate(ctx);
    const result = await tool.execute({}, ctx);
    assert.equal(result.slackDirectory, "ok");
    assert.equal(result.totalMatched, 6);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.members.map((m: { name: string }) => m.name),
      ["Member", "Mobile teammate", "Slack teammate", "Unverified", "Another", "Design Lead"]);
    assert.equal(result.members[0].role, "admin");
    assert.equal(result.members[0].slackUserId, "USENDER");
    assert.equal(result.members[0].email, userId + "@example.test");
    assert.equal(result.members[2].slackUserId, "UHASH");
    assert.equal(result.members[2].email, "planning@example.test");
    assert.equal(result.members[2].source, "team_member");
    assert.equal(result.members[3].slackUserId, undefined);
    assert.deepEqual(result.members[5], {
      name: "Design Lead", email: "design@example.test", source: "slack_workspace", inWorkspace: true,
      slackDisplayName: "Designer", slackRealName: "Design Lead", slackHandle: "studio", slackUserId: "ULISTENER",
    });
    assert.doesNotMatch(JSON.stringify(result), /@(?:slack|whatsapp)\.invalid|UOMIT/i);
  }
  const { list_team_members: tool } = await evaluate(web);
  for (const query of ["DESIGNER", "gn LeAd", "@StuDio", "sign@ex", "uListen"]) {
    const result = await tool.execute(tool.inputSchema.parse({ query: " " + query + " " }), web);
    assert.equal(result.totalMatched, 1);
    assert.equal(result.members[0].slackUserId, "ULISTENER");
  }
  const limited = await tool.execute({ query: "teamMate", limit: 1 }, web);
  assert.equal(limited.totalMatched, 2);
  assert.equal(limited.members.length, 1);
  assert.equal(limited.truncated, true);
  assert.equal((await tool.execute({ query: ".invalid" }, web)).totalMatched, 0);
  for (const input of [{ query: " " }, { query: "x".repeat(101) }, { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { orgId }]) {
    assert.equal(tool.inputSchema.safeParse(input).success, false);
  }
  assert.equal((await db.query.member.findMany({ where: { organizationId: orgId } })).length, 4);
});

test("a previously offered directory tool rechecks membership and the live Slack audience on every call", async t => {
  const { orgId, userId, memberId, room, makeContext } = await slackWorkspace(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  const ctx = makeContext("CPUBLIC");
  const { list_team_members: tool } = await evaluate(ctx);
  await tool.execute({}, ctx);
  for (const flag of ["external", "guest", "unavailable", "senderGuest"] as const) {
    room[flag] = true;
    assert.equal(await evaluate(makeContext("CPUBLIC")), null);
    await assert.rejects(tool.execute({}, ctx), /verified internal chat/);
    room[flag] = false;
  }
  const external = memberAuth("waka-slack", { orgId, userId: null, memberId: null }, {
    slackTeamId: ctx.channel.metadata.teamId, slackUserId: "UEXTERNAL", slackThreadId: "CPUBLIC:123.456", slackExternalSender: "true",
  });
  for (const principal of [external, memberAuth("waka-web", { orgId, userId, memberId: null }),
    memberAuth("waka-web", { orgId, userId: randomUUID(), memberId })]) {
    const denied = context(principal);
    assert.equal(await evaluate(denied), null);
    await assert.rejects(tool.execute({}, denied), /verified internal chat/);
  }
});

test("Slack failures return only current team rows, without waiting for a rate limit or caching a partial directory", async t => {
  const workspace = await slackWorkspace(t);
  const ctx = context(memberAuth("waka-web", workspace));
  const { list_team_members: tool } = await evaluate(ctx);
  const team = workspace.makeContext("DDIRECT").channel.metadata.teamId;
  let calls = 0;
  mockList(t, () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 429, headers: { "retry-after": "60" } });
    if (calls === 2) throw new TypeError("network unavailable");
    if (calls === 3) return Response.json({ ok: true, members: [
      { id: "UPARTIAL", team_id: team, is_restricted: false },
    ], response_metadata: { next_cursor: "more" } });
    return Response.json({ ok: false, error: "missing_scope" });
  });
  const expected = [{ source: "team_member", role: "member", name: "Member", email: workspace.userId + "@example.test" }];
  for (const count of [1, 2, 4]) {
    const result = await tool.execute({}, ctx);
    assert.equal(result.slackDirectory, "unavailable");
    assert.deepEqual(result.members, expected);
    assert.equal(calls, count);
  }
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, workspace.orgId));
  const result = await tool.execute({}, ctx);
  assert.equal(result.slackDirectory, "not_connected");
  assert.deepEqual(result.members, expected);
  assert.equal(calls, 4);
});

test("bounded Slack pages expire and never survive token rotation or disconnect", async t => {
  const workspace = await slackWorkspace(t);
  const team = workspace.makeContext("DDIRECT").channel.metadata.teamId;
  const ctx = context(memberAuth("waka-web", workspace));
  const { list_team_members: tool } = await evaluate(ctx);
  const cursors: string[] = [];
  mockList(t, fields => {
    cursors.push(fields.get("cursor") ?? "");
    const page = cursors.length;
    const members = Array.from({ length: 20 }, (_, i) => ({ id: "U" + page + "N" + i, team_id: team, is_restricted: false }));
    return Response.json({ ok: true, members, response_metadata: { next_cursor: page < 6 ? String(page) : "" } });
  });
  const result = await tool.execute({}, ctx);
  assert.equal(result.members.length, 50);
  assert.equal(result.totalMatched, 101);
  assert.equal(result.truncated, true);
  assert.equal(result.slackDirectory, "truncated");
  assert.equal(await slackMentionLookup(workspace.orgId, team), undefined, "partial directories cannot establish uniqueness");
  assert.equal((await tool.execute({ query: "U5N", limit: 100 }, ctx)).totalMatched, 20);
  assert.deepEqual(cursors, ["", "1", "2", "3", "4"]);
  await db.update(tables.slackConnection).set({ botTokenSealed: sealChannelSecret(randomUUID()) })
    .where(eq(tables.slackConnection.organizationId, workspace.orgId));
  const fresh = await tool.execute({ query: "U5N" }, ctx);
  assert.equal(fresh.slackDirectory, "ok");
  assert.equal(fresh.totalMatched, 0);
  assert.equal(cursors.length, 6);
  const expired = Date.now() + 5 * 60_000 + 1;
  t.mock.method(Date, "now", () => expired);
  assert.equal((await tool.execute({ query: "U7N" }, ctx)).totalMatched, 20);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, workspace.orgId));
  const disconnected = await tool.execute({}, ctx);
  assert.equal(disconnected.slackDirectory, "not_connected");
  assert.equal(disconnected.totalMatched, 1);
  assert.equal(cursors.length, 7);
});

test("slackChannelMentionLookup resolves only internal full members in the target channel and fails closed", async t => {
  const workspace = await slackWorkspace(t);
  const team = workspace.makeContext("CEXTERNAL").channel.metadata.teamId;
  const full = { team_id: team, is_restricted: false };
  let membersResponse: () => Response = () => Response.json({
    ok: true, members: ["UBOT", "UINROOM", "UEXTERNAL", "UGUEST", "UALEX1"],
  });
  let listResponse: () => Response = () => Response.json({
    ok: true, members: [
      { ...full, id: "UINROOM", profile: { display_name: "Sam InRoom" } },
      { ...full, id: "UOUTROOM", profile: { display_name: "Maya OutRoom" } },
      { ...full, id: "UALEX1", profile: { display_name: "Alex" } },
      { ...full, id: "UALEX2", profile: { display_name: "Alex" } },
      { id: "UGUEST", team_id: team, is_restricted: true, profile: { display_name: "Guest User" } },
      { id: "UEXTERNAL", team_id: "TOTHER", is_restricted: false, is_external: true, profile: { display_name: "Partner User" } },
      { id: "UBOT", team_id: team, is_bot: true, profile: { display_name: "Setall Bot" } },
    ],
  });
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/api/users.list") return listResponse();
    if (url.pathname === "/api/conversations.members") return membersResponse();
    return previous(input, init);
  });

  const mentions = await slackChannelMentionLookup(workspace.orgId, team, "CEXTERNAL");
  assert.ok(mentions);
  assert.equal(
    linkifySlackMarkdown("Hi @Sam InRoom, @Alex, @Maya OutRoom, @Guest User, @Partner User, @Setall Bot", { mentions }),
    "Hi <@UINROOM>, <@UALEX1>, @Maya OutRoom, @Guest User, @Partner User, @Setall Bot",
  );

  // Two internal members in the same channel sharing a name stay ambiguous.
  membersResponse = () => Response.json({ ok: true, members: ["UBOT", "UINROOM", "UALEX1", "UALEX2"] });
  const ambiguous = await slackChannelMentionLookup(workspace.orgId, team, "CEXTERNAL");
  assert.ok(ambiguous);
  assert.equal(linkifySlackMarkdown("@Sam InRoom and @Alex", { mentions: ambiguous }), "<@UINROOM> and @Alex");

  // DM IDs and incomplete/failing roster lookups fail closed.
  assert.equal(await slackChannelMentionLookup(workspace.orgId, team, "DDIRECT"), undefined);
  membersResponse = () => Response.json({ ok: false, error: "missing_scope" });
  assert.equal(await slackChannelMentionLookup(workspace.orgId, team, "CEXTERNAL"), undefined);

  // Truncated workspace directory fails closed.
  membersResponse = () => Response.json({ ok: true, members: ["UBOT", "UINROOM"] });
  await db.update(tables.slackConnection).set({ botTokenSealed: sealChannelSecret(randomUUID()) })
    .where(eq(tables.slackConnection.organizationId, workspace.orgId));
  listResponse = () => Response.json({
    ok: true,
    members: [{ ...full, id: "UINROOM", profile: { display_name: "Sam InRoom" } }],
    response_metadata: { next_cursor: "more" },
  });
  assert.equal(await slackChannelMentionLookup(workspace.orgId, team, "CEXTERNAL"), undefined);
});

test("ambiguous verified accounts do not claim Slack identities and another team stays private", async t => {
  const workspace = await slackWorkspace(t);
  const team = workspace.makeContext("DDIRECT").channel.metadata.teamId;
  const other = await makeTestOrg();
  const id = randomUUID();
  t.after(async () => { await dropTestOrgs([other]); await dropTestUsers([id]); });
  const email = workspace.userId + "@EXAMPLE.TEST";
  await db.insert(tables.user).values({ id, name: "Other team", email, emailVerified: true });
  await makeTestMember(other, id);
  const ctx = context(memberAuth("waka-web", workspace));
  mockList(t, () => Response.json({ ok: true, members: [{ id: "UAMBIGUOUS", team_id: team, is_restricted: false, profile: { email } }] }));
  const result = await (await evaluate(ctx)).list_team_members.execute({}, ctx);
  assert.equal(result.members.length, 2);
  assert.equal(result.members[0].slackUserId, undefined);
  assert.equal(result.members[1].source, "slack_workspace");
  assert.doesNotMatch(JSON.stringify(result), /Other team/);
});

test("Teams exposes only current room contacts and rechecks access after discovery", async t => {
  const orgId = await makeTestOrg(), userId = randomUUID(), tenantId = randomUUID(), installation = randomUUID();
  const email = userId + "@example.test";
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
  });
  t.mock.property(process, "env", { ...process.env, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    BETTER_AUTH_URL: "https://example.test", WAKA_FLAG_TEAMS_CHANNEL: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Owner", email, emailVerified: true });
  await makeTestMember(orgId, userId);
  await db.insert(tables.teamsConnection).values({ id: installation, organizationId: orgId, teamsTenantId: tenantId, createdAt: new Date(),
    botId: "bot", serviceUrl: "https://smba.trafficmanager.net/emea/" });
  const from = { id: "sender", tenantId, aadObjectId: randomUUID(), email, userPrincipalName: email, userRole: "member" };
  const host = randomUUID();
  await teamsChannelHost({ orgId, connectionId: installation, room: "internal" }, { channelData: { team: { aadGroupId: host } } });
  const peer = { id: "peer", tenantId, aadObjectId: randomUUID(), name: "Alex", userRole: "member" };
  const firstPage = [from, ...Array.from({ length: 199 }, (_, i) => ({
    id: "member-" + i, aadObjectId: randomUUID(), tenantId, userRole: "member",
  }))];
  const continuation = "page 2+/=&";
  const graphPath = "/v1.0/teams/" + host + "/channels/internal/allMembers";
  let secondPage: "ok" | "denied" | "loop" = "ok";
  let graphGuest = false;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", token_type: "Bearer", expires_in: 3600 });
    if (url.hostname === "graph.microsoft.com") {
      assert.equal(url.pathname, graphPath);
      const last = url.searchParams.has("$skiptoken");
      const value = (last ? [peer] : firstPage).map(p => ({
        "@odata.type": "#microsoft.graph.aadUserConversationMember", id: p.id,
        userId: p.aadObjectId, tenantId: p.tenantId, roles: last && graphGuest ? ["guest"] : [],
      }));
      return Response.json({ value, "@odata.count": 201, ...(!last && { "@odata.nextLink": url.href + "?$skiptoken=next" }) });
    }
    assert.equal(url.hostname, "smba.trafficmanager.net");
    if (url.pathname === "/emea/v3/conversations/internal/members/sender") return Response.json(from);
    assert.equal(url.pathname, "/emea/v3/conversations/internal/pagedmembers");
    assert.equal(url.searchParams.get("pageSize"), "200");
    if (!url.searchParams.has("continuationToken")) return Response.json({ members: firstPage, continuationToken: continuation });
    assert.equal(url.searchParams.get("continuationToken"), continuation);
    if (secondPage === "denied") return new Response(null, { status: 403 });
    return Response.json({ members: [peer], ...(secondPage === "loop" && { continuationToken: continuation }) });
  });
  const attrs = { orgId, userId, memberId: `m-${orgId}-${userId}`, teamsConversationType: "channel",
    teamsConversationId: "internal;messageid=root", teamsConnectionId: installation, teamsTenantId: tenantId,
    teamsUserId: from.id, teamsAadObjectId: from.aadObjectId };
  const ctx = { session: { auth: { current: { principalType: "user", principalId: userId, authenticator: "waka-teams",
    attributes: attrs } } }, abortSignal: new AbortController().signal };
  const tools = await evaluate(ctx);
  assert.deepEqual(await tools.list_team_members.execute({ query: "aLeX" }, ctx),
    { members: [{ name: "Alex" }], totalMatched: 1, truncated: false });
  assert.equal((await tools.list_team_members.execute({ limit: 1 }, ctx)).truncated, true);
  const settings = () => tools.teams_channel_settings.execute({}, ctx);
  assert.equal((await settings()).unmentionedFollowUps, true);
  assert.equal((await settings()).editable, false);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, userId));
  assert.equal(await setTeamsFollow({ orgId, connectionId: installation, room: "internal" }, userId, false, new Date()), "changed");
  assert.equal((await settings()).unmentionedFollowUps, false);
  assert.equal((await settings()).editable, true);
  Object.assign(attrs, { teamsFollow: "true" });
  await assert.rejects(settings(), /verified internal Teams/);
  Reflect.deleteProperty(attrs, "teamsFollow");
  Object.assign(attrs, { scheduledSegmentId: "scheduled" });
  assert.equal(await evaluate(ctx), null);
  Reflect.deleteProperty(attrs, "scheduledSegmentId");
  for (const failure of ["denied", "loop"] as const) {
    secondPage = failure;
    assert.equal(await evaluate(ctx), null);
    await assert.rejects(tools.list_team_members.execute({ query: "Alex" }, ctx), /verified internal Teams/);
  }
  secondPage = "ok";
  graphGuest = true;
  assert.equal(await evaluate(ctx), null); // A late Graph guest contradicts Connector.
  peer.userRole = "guest";
  assert.equal(await evaluate(ctx), null);
  graphGuest = false;
  peer.userRole = "member";
  peer.tenantId = randomUUID(); // A federated participant need not have the guest role.
  assert.equal(await evaluate(ctx), null);
  for (const tool of [tools.list_team_members, tools.teams_channel_settings]) {
    await assert.rejects(tool.execute({}, ctx), /verified internal Teams/);
  }
});
