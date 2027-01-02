import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { startFakeMcpServer } from "@waka/connector-client/testing";
import { db, deleteUserDatabaseRecords, requireRow, tables, toolPolicyStore, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import * as teamRoute from "../../app/api/orgs/[orgId]/team/route";
import * as apiList from "../../app/api/orgs/[orgId]/custom-apis/route";
import * as apiDetail from "../../app/api/orgs/[orgId]/custom-apis/[id]/route";
import * as apiPolicies from "../../app/api/orgs/[orgId]/custom-apis/[id]/tools/route";
import * as apiSetup from "../../app/api/connect-api/[token]/route";
import * as serviceToolRoutes from "./service-tool-routes";
import { servicePermissions } from "../../agent/integrations/manage";
import { customApisForTurn } from "../../agent/integrations/api-requests";
import { mcpServersForTurn } from "../../agent/integrations/mcp";
import dynamicIntegrations, { integrationTools } from "../../agent/tools/integrations";
import { activeConnectedSummary } from "../../agent/lib/connected-summary";
import { runtimeCapabilities } from "../../agent/lib/runtime-capabilities";
import { slackWorkspace } from "../../agent/lib/slack-room-fixture";
import { memberAuth } from "../../agent/lib/whatsapp-auth";
import { setSessionResolverForTests } from "../auth/session-user";
import { notifyMcpSignInLost } from "../notification-emails";
import { docDataAccess } from "./doc-data";
import { addMcpServer, editMcpServer, listMcpServerViews, removeMcpServer, testMcpServer } from "./mcp-servers";
import { startMcpOAuth } from "./mcp-oauth";
import type { OrgActor } from "./org-context";
import { setAllowMemberCustomTools } from "./team-settings";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");

const req = (data?: unknown, method = data ? "POST" : "GET") =>
  new Request("http://localhost", data ? { method, body: JSON.stringify(data) } : { method });
const params = <T>(value: T) => ({ params: Promise.resolve(value) });
const inEve = <T>(run: () => T): T => contextStorage.run(new ContextContainer(), run);

after(() => db.$client.end());

async function setup(t: TestContext) {
  const prevAllow = process.env.WAKA_MCP_ALLOW_PRIVATE;
  const prevAisa = process.env.AISA_API_KEY;
  const prevOomol = process.env.OOMOL_PERSONAL_API_KEY;
  const prevSecret = process.env.CHANNEL_SECRET_KEY;
  process.env.WAKA_MCP_ALLOW_PRIVATE = "1";
  process.env.AISA_API_KEY = "";
  process.env.OOMOL_PERSONAL_API_KEY = "";
  process.env.CHANNEL_SECRET_KEY ||= "personal-custom-tools-test-secret-32";
  t.after(() => {
    if (prevAllow === undefined) delete process.env.WAKA_MCP_ALLOW_PRIVATE;
    else process.env.WAKA_MCP_ALLOW_PRIVATE = prevAllow;
    if (prevAisa === undefined) delete process.env.AISA_API_KEY;
    else process.env.AISA_API_KEY = prevAisa;
    if (prevOomol === undefined) delete process.env.OOMOL_PERSONAL_API_KEY;
    else process.env.OOMOL_PERSONAL_API_KEY = prevOomol;
    if (prevSecret === undefined) delete process.env.CHANNEL_SECRET_KEY;
    else process.env.CHANNEL_SECRET_KEY = prevSecret;
  });

  const f = await slackWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const memberUser = await makeTestUser();
  const peerUser = await makeTestUser();
  await makeTestMember(f.orgId, memberUser);
  await makeTestMember(f.orgId, peerUser);
  const memberRow = await db.query.member.findFirst({ where: { organizationId: f.orgId, userId: memberUser } }).then(requireRow);
  const peerRow = await db.query.member.findFirst({ where: { organizationId: f.orgId, userId: peerUser } }).then(requireRow);
  t.after(() => dropTestUsers([memberUser, peerUser]));

  let currentUserId: string | null = f.userId;
  setSessionResolverForTests(async () => currentUserId);
  t.after(() => setSessionResolverForTests());

  const teamMcp = await startFakeMcpServer({
    tools: [{ name: "team_lookup", description: "Team lookup", annotations: { readOnlyHint: true } }],
  });
  const personalMcp = await startFakeMcpServer({
    tools: [{ name: "my_lookup", description: "Personal lookup", annotations: { readOnlyHint: true },
      handler: () => ({ content: [{ type: "text", text: "personal-ok" }] }) }],
  });
  t.after(async () => { await teamMcp.close(); await personalMcp.close(); });

  const adminActor: OrgActor = { organizationId: f.orgId, userId: f.userId, memberId: f.memberId, role: "admin" };
  const memberActor: OrgActor = { organizationId: f.orgId, userId: memberUser, memberId: memberRow.id, role: "member" };
  const peerActor: OrgActor = { organizationId: f.orgId, userId: peerUser, memberId: peerRow.id, role: "member" };

  const webCtx = (who: { userId: string; memberId: string }, extra: Record<string, unknown> = {}) => {
    const ctx = f.makeContext("CROOM");
    const principal = memberAuth("waka-web", { orgId: f.orgId, userId: who.userId, memberId: who.memberId }, {
      webThreadId: webThreadId(who.memberId),
      ...extra,
    });
    ctx.session.auth.current = ctx.session.auth.initiator = principal;
    return ctx;
  };

  return {
    ...f,
    adminActor,
    memberActor,
    peerActor,
    memberUser,
    memberRow,
    peerUser,
    peerRow,
    teamMcp,
    personalMcp,
    webCtx,
    login: (id: string | null) => { currentUserId = id; },
  };
}

test("admin switch defaults to on, enforces privacy across personal MCP and API, and immediately pauses without deleting", async t => {
  const f = await setup(t);

  // 1. Default admin switch is ON; only admins can toggle it.
  f.login(f.memberUser);
  const initialTeam = await (await teamRoute.GET(req(), params({ orgId: f.orgId }))).json();
  assert.equal(initialTeam.allowMemberCustomTools, true);
  assert.equal((await teamRoute.PATCH(req({ allowMemberCustomTools: false }, "PATCH"), params({ orgId: f.orgId }))).status, 403);

  // 2. Admin adds a team MCP server & team API; member adds personal MCP & API with the exact same names.
  const addedTeamMcp = await addMcpServer(f.adminActor, { name: "CRM", url: f.teamMcp.url, scope: "team" });
  assert.ok(addedTeamMcp.ok);
  assert.equal(addedTeamMcp.server.scope, "team");

  const addedPersonalMcp = await addMcpServer(f.memberActor, { name: "CRM", url: f.personalMcp.url, scope: "personal" });
  assert.ok(addedPersonalMcp.ok);
  assert.equal(addedPersonalMcp.server.scope, "personal");
  assert.equal(addedPersonalMcp.server.canManage, true);
  assert.equal(addedPersonalMcp.server.pausedByAdmin, undefined);

  // Same name allowed for another member's personal MCP too; external channels rejected on personal MCP.
  const peerPersonalMcp = await addMcpServer(f.peerActor, { name: "CRM", url: f.personalMcp.url, scope: "personal" });
  assert.ok(peerPersonalMcp.ok);
  assert.deepEqual(await addMcpServer(f.memberActor, { name: "Ext", url: f.personalMcp.url, scope: "personal", allowExternalChannels: true }),
    { ok: false, status: 400, error: "invalid_input" });
  assert.deepEqual(await editMcpServer(f.memberActor, addedPersonalMcp.server.id, { allowExternalChannels: true }),
    { ok: false, status: 400, error: "invalid_input" });

  // 3. Strict privacy for personal MCP: neither team admin nor another member can see, edit, test, OAuth, or delete it.
  const adminList = await listMcpServerViews(f.adminActor);
  assert.deepEqual(adminList.servers.map(s => [s.id, s.scope]), [[addedTeamMcp.server.id, "team"]]);
  const memberList = await listMcpServerViews(f.memberActor);
  assert.deepEqual(memberList.servers.map(s => [s.id, s.scope]).sort(),
    [[addedTeamMcp.server.id, "team"], [addedPersonalMcp.server.id, "personal"]].sort());

  for (const intruder of [f.adminActor, f.peerActor]) {
    assert.deepEqual(await editMcpServer(intruder, addedPersonalMcp.server.id, { enabled: false }), { ok: false, status: 404, error: "not_found" });
    assert.deepEqual(await testMcpServer(intruder, { id: addedPersonalMcp.server.id }), { ok: false, status: 404, error: "not_found" });
    assert.deepEqual(await removeMcpServer(intruder, addedPersonalMcp.server.id), { ok: false, status: 404, error: "not_found" });
    assert.deepEqual(await startMcpOAuth(intruder, addedPersonalMcp.server.id, { ...process.env, BETTER_AUTH_URL: "https://waka.example.com" }),
      { ok: false, status: 404, error: "not_found" });
  }
  f.login(f.userId); // admin
  assert.equal((await serviceToolRoutes.readServiceTools(req(), { orgId: f.orgId, source: "mcp", targetId: addedPersonalMcp.server.id })).status, 404);
  assert.equal((await serviceToolRoutes.patchServiceTools(req({ actionId: "my_lookup", mode: "off" }, "PATCH"), { orgId: f.orgId, source: "mcp", targetId: addedPersonalMcp.server.id })).status, 404);
  f.login(f.memberUser); // owner CAN read and update their own personal MCP tool policy
  const ownerToolsRes = await serviceToolRoutes.readServiceTools(req(), { orgId: f.orgId, source: "mcp", targetId: addedPersonalMcp.server.id });
  assert.equal(ownerToolsRes.status, 200);
  assert.equal((await ownerToolsRes.json()).canManage, true);
  assert.equal((await serviceToolRoutes.patchServiceTools(req({ actionId: "my_lookup", mode: "ask" }, "PATCH"), { orgId: f.orgId, source: "mcp", targetId: addedPersonalMcp.server.id })).status, 200);

  // 4. Personal Custom API + 24-hour setup link + strict privacy.
  const apiBody = { name: "Billing", authType: "bearer", allowedMethods: ["GET", "POST"], baseUrl: "https://1.1.1.1/billing", credentials: { secret: randomUUID() } };
  f.login(f.userId);
  const teamApiRes = await apiList.POST(req({ ...apiBody, scope: "team" }), params({ orgId: f.orgId }));
  assert.equal(teamApiRes.status, 201);
  const teamApi = (await teamApiRes.json()).api;

  f.login(f.memberUser);
  assert.equal((await apiList.POST(req({ ...apiBody, scope: "personal", allowExternalChannels: true }), params({ orgId: f.orgId }))).status, 400);
  const personalApiRes = await apiList.POST(req({ ...apiBody, scope: "personal" }), params({ orgId: f.orgId }));
  assert.equal(personalApiRes.status, 201);
  const personalApi = (await personalApiRes.json()).api;
  assert.equal(personalApi.scope, "personal");
  assert.equal(personalApi.canManage, true);

  for (const [method, route] of [["DELETE", apiDetail.DELETE], ["PATCH", apiPolicies.PATCH]] as const) {
    const response = await route(req({}, method), params({ orgId: f.orgId, id: teamApi.id }));
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "forbidden_role" });
  }

  // Admin & peer CANNOT see, read, edit, delete, or change permissions of member's personal API.
  for (const intruderId of [f.userId, f.peerUser]) {
    f.login(intruderId);
    const listedApis = await (await apiList.GET(req(), params({ orgId: f.orgId }))).json();
    assert.deepEqual(listedApis.apis.map((a: { id: string }) => a.id), [teamApi.id]);
    const hidden = await apiDetail.GET(req(), params({ orgId: f.orgId, id: personalApi.id }));
    assert.equal(hidden.status, 404);
    assert.deepEqual(await hidden.json(), { error: "not_found" });
    assert.equal((await apiDetail.PATCH(req({ enabled: false }, "PATCH"), params({ orgId: f.orgId, id: personalApi.id }))).status, 404);
    assert.equal((await apiDetail.DELETE(req(undefined, "DELETE"), params({ orgId: f.orgId, id: personalApi.id }))).status, 404);
    assert.equal((await apiPolicies.GET(req(), params({ orgId: f.orgId, id: personalApi.id }))).status, 404);
    assert.equal((await apiPolicies.PATCH(req({ actionId: "POST", mode: "auto" }, "PATCH"), params({ orgId: f.orgId, id: personalApi.id }))).status, 404);
  }

  // Personal 24-hour setup link created in direct chat is strictly owner-only (even admin gets 403).
  const memberWeb = f.webCtx({ userId: f.memberUser, memberId: f.memberRow.id });
  const { setup: setupTool } = (await customApisForTurn(memberWeb as never))!;
  const draftRes = await setupTool!.execute({ name: "Draft API", authType: "bearer", allowedMethods: ["GET"], baseUrl: "https://1.1.1.1/draft" } as never, memberWeb as never) as { url: string; scope: string };
  assert.equal(draftRes.scope, "personal");
  const draftToken = new URL(draftRes.url).pathname.split("/").at(-1)!;
  f.login(f.userId); // admin
  assert.equal((await apiSetup.GET(req(), params({ token: draftToken }))).status, 403);
  assert.equal((await apiSetup.POST(req({ secret: randomUUID() }), params({ token: draftToken }))).status, 403);
  f.login(f.memberUser);
  assert.equal((await apiSetup.GET(req(), params({ token: draftToken }))).status, 200);

  // 5. Turning OFF admin switch immediately pauses personal items while allowing view + delete.
  f.login(f.userId);
  const toggledOff = await teamRoute.PATCH(req({ allowMemberCustomTools: false }, "PATCH"), params({ orgId: f.orgId }));
  assert.equal(toggledOff.status, 200);
  assert.equal((await toggledOff.json()).allowMemberCustomTools, false);

  // Creating new personal MCP/API, editing, testing, updating policies, and finishing a personal draft link are all blocked.
  assert.deepEqual(await addMcpServer(f.memberActor, { name: "New One", url: f.personalMcp.url, scope: "personal" }),
    { ok: false, status: 403, error: "member_custom_tools_disabled" });
  assert.deepEqual(await editMcpServer(f.memberActor, addedPersonalMcp.server.id, { name: "Renamed" }),
    { ok: false, status: 403, error: "member_custom_tools_disabled" });
  assert.deepEqual(await testMcpServer(f.memberActor, { id: addedPersonalMcp.server.id }),
    { ok: false, status: 403, error: "member_custom_tools_disabled" });
  f.login(f.memberUser);
  assert.equal((await apiList.POST(req({ ...apiBody, name: "Blocked", scope: "personal" }), params({ orgId: f.orgId }))).status, 403);
  assert.equal((await apiDetail.PATCH(req({ name: "Renamed" }, "PATCH"), params({ orgId: f.orgId, id: personalApi.id }))).status, 403);
  assert.equal((await apiPolicies.PATCH(req({ actionId: "GET", mode: "ask" }, "PATCH"), params({ orgId: f.orgId, id: personalApi.id }))).status, 403);
  assert.equal((await serviceToolRoutes.patchServiceTools(req({ actionId: "my_lookup", mode: "auto" }, "PATCH"), { orgId: f.orgId, source: "mcp", targetId: addedPersonalMcp.server.id })).status, 403);
  assert.equal((await apiSetup.POST(req({ secret: randomUUID() }), params({ token: draftToken }))).status, 403);

  // Owner can STILL view (pausedByAdmin: true) and DELETE their saved personal items!
  const pausedMcps = await listMcpServerViews(f.memberActor);
  const pausedPersonalMcp = pausedMcps.servers.find(s => s.id === addedPersonalMcp.server.id)!;
  assert.equal(pausedPersonalMcp.pausedByAdmin, true);
  assert.equal(pausedMcps.canAddPersonal, false);
  const pausedApis = await (await apiList.GET(req(), params({ orgId: f.orgId }))).json();
  assert.equal(pausedApis.apis.find((a: { id: string }) => a.id === personalApi.id).pausedByAdmin, true);
  assert.equal(pausedApis.canAddPersonal, false);

  assert.deepEqual(await removeMcpServer(f.memberActor, addedPersonalMcp.server.id), { ok: true });
  const removed = await apiDetail.DELETE(req(undefined, "DELETE"), params({ orgId: f.orgId, id: personalApi.id }));
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { ok: true });
});

test("Phase 1 runtime restricts personal MCP/API to 1:1 direct chats and personal DM scheduled tasks, and blocks Docs/Goals/channels/paused state", async t => {
  const f = await setup(t);

  const teamMcpRes = await addMcpServer(f.adminActor, { name: "Team CRM", url: f.teamMcp.url, scope: "team" });
  const personalMcpRes = await addMcpServer(f.memberActor, { name: "My CRM", url: f.personalMcp.url, scope: "personal" });
  assert.ok(teamMcpRes.ok && personalMcpRes.ok);

  f.login(f.userId);
  const teamApi = (await (await apiList.POST(req({
    name: "Team API", authType: "bearer", allowedMethods: ["GET"], baseUrl: "https://1.1.1.1/team", credentials: { secret: randomUUID() }, scope: "team",
  }), params({ orgId: f.orgId }))).json()).api;
  f.login(f.memberUser);
  const personalApi = (await (await apiList.POST(req({
    name: "My API", authType: "bearer", allowedMethods: ["GET"], baseUrl: "https://1.1.1.1/my", credentials: { secret: randomUUID() }, scope: "personal",
  }), params({ orgId: f.orgId }))).json()).api;

  const memberDirect = f.webCtx({ userId: f.memberUser, memberId: f.memberRow.id });
  const adminDirect = f.webCtx({ userId: f.userId, memberId: f.memberId });

  // 1:1 direct chat: member sees both team + personal; admin sees ONLY team.
  const memberTurnMcps = await mcpServersForTurn(memberDirect as never);
  assert.deepEqual(memberTurnMcps!.map(s => [s.name, s.scope]).sort(), [["My CRM", "personal"], ["Team CRM", "team"]]);
  const memberTurnApis = await customApisForTurn(memberDirect as never);
  assert.deepEqual(memberTurnApis!.targets.map(a => [a.name, a.scope]).sort(), [["My API", "personal"], ["Team API", "team"]]);

  const adminTurnMcps = await mcpServersForTurn(adminDirect as never);
  assert.deepEqual(adminTurnMcps!.map(s => s.name), ["Team CRM"]);
  const adminTurnApis = await customApisForTurn(adminDirect as never);
  assert.deepEqual(adminTurnApis!.targets.map(a => a.name), ["Team API"]);

  // Connected summary & runtimeCapabilities include personal items only in direct chat for the owner.
  const directSummary = await activeConnectedSummary({ orgId: f.orgId, userId: f.memberUser, personalCustomOwnerMemberId: f.memberRow.id });
  assert.deepEqual(directSummary.mcpServers, ["Team CRM"]);
  assert.deepEqual(directSummary.personalMcpServers, ["My CRM"]);
  assert.deepEqual(directSummary.customApis, ["Team API"]);
  assert.deepEqual(directSummary.personalCustomApis, ["My API"]);
  const caps = await runtimeCapabilities(memberDirect.session.auth as never, AbortSignal.timeout(10_000));
  assert.equal(caps.mcpServers.status, "ok");
  assert.deepEqual([...caps.mcpServers.names].sort(), ["My CRM", "Team CRM"]);
  assert.deepEqual(caps.mcpServers.personalNames, ["My CRM"]);
  assert.equal(caps.customApis.status, "ok");
  assert.deepEqual([...caps.customApis.names].sort(), ["My API", "Team API"]);
  assert.deepEqual(caps.customApis.personalNames, ["My API"]);

  // Personal scheduled task delivering to 1:1 direct chat: ALLOWED.
  const personalScheduled = f.webCtx({ userId: f.memberUser, memberId: f.memberRow.id }, {
    scheduledOccurrenceId: "occ-1", scheduledVisibility: "personal",
  });
  assert.deepEqual((await mcpServersForTurn(personalScheduled as never))!.map(s => s.name).sort(), ["My CRM", "Team CRM"]);
  assert.deepEqual((await customApisForTurn(personalScheduled as never))!.targets.map(a => a.name).sort(), ["My API", "Team API"]);

  // Non-Phase-1 surfaces MUST exclude personal items:
  // (a) Web DM Goal thread, (b) goalId attribute, (c) webAudience, (d) eventRunId, (e) org scheduled task, (f) shared channel.
  const blockedContexts = [
    ["web DM goal thread", f.webCtx({ userId: f.memberUser, memberId: f.memberRow.id }, { webThreadId: webThreadId(f.memberRow.id, "goal-12345678901234567890123456") })],
    ["goalId turn", f.webCtx({ userId: f.memberUser, memberId: f.memberRow.id }, { goalId: "goal-abc" })],
    ["shared web goal", f.webCtx({ userId: f.memberUser, memberId: f.memberRow.id }, { webAudience: "team" })],
    ["event trigger", f.webCtx({ userId: f.memberUser, memberId: f.memberRow.id }, { eventRunId: "evt-1" })],
    ["team scheduled task", f.webCtx({ userId: f.memberUser, memberId: f.memberRow.id }, { scheduledOccurrenceId: "occ-2", scheduledVisibility: "org" })],
  ] as const;

  for (const [label, ctx] of blockedContexts) {
    assert.deepEqual((await mcpServersForTurn(ctx as never))!.map(s => s.name), ["Team CRM"], `MCP blocked in ${label}`);
    assert.deepEqual((await customApisForTurn(ctx as never))!.targets.map(a => a.name), ["Team API"], `API blocked in ${label}`);
  }

  // Docs/Sites live data MUST block personal MCP & personal API even for the owner, while allowing team ones.
  assert.ok(await docDataAccess(f.orgId, { memberId: f.memberRow.id, connectionId: null, customApiId: teamApi.id, mcpServerId: null, operation: "GET" }));
  assert.equal(await docDataAccess(f.orgId, { memberId: f.memberRow.id, connectionId: null, customApiId: personalApi.id, mcpServerId: null, operation: "GET" }), null);
  assert.ok(await docDataAccess(f.orgId, { memberId: f.memberRow.id, connectionId: null, customApiId: null, mcpServerId: teamMcpRes.server.id, operation: "team_lookup" }));
  assert.equal(await docDataAccess(f.orgId, { memberId: f.memberRow.id, connectionId: null, customApiId: null, mcpServerId: personalMcpRes.server.id, operation: "my_lookup" }), null);

  // Mid-turn immediate pause: load tools while ON, then admin turns switch OFF → execution fails immediately!
  const toolsBeforePause = await inEve(() => dynamicEvaluate(dynamicIntegrations)(memberDirect)) as NonNullable<ReturnType<typeof integrationTools>>;
  await setAllowMemberCustomTools(f.adminActor, false);
  assert.deepEqual((await mcpServersForTurn(memberDirect as never))!.map(s => s.name), ["Team CRM"]);
  assert.deepEqual((await customApisForTurn(memberDirect as never))!.targets.map(a => a.name), ["Team API"]);
  await assert.rejects(
    async () => toolsBeforePause.integration_execute.execute(
      { actionId: `mcp:${personalMcpRes.server.id}:my_lookup`, input: {} } as never,
      { ...memberDirect, abortSignal: AbortSignal.timeout(10_000) } as never,
    ),
    /unavailable/i,
  );

  // While paused, chat can inspect only team APIs, even for the personal API owner.
  const list = (targetId: string) => servicePermissions(process.env).execute!(
    { action: "list_permissions", source: "custom_api", targetId } as never, memberDirect as never,
  );
  assert.ok(await list(teamApi.id));
  await assert.rejects(async () => list(personalApi.id), /visible accounts/);

  // Turning switch back ON immediately restores personal items.
  await setAllowMemberCustomTools(f.adminActor, true);
  assert.deepEqual((await mcpServersForTurn(memberDirect as never))!.map(s => s.name).sort(), ["My CRM", "Team CRM"]);
  assert.ok(await list(personalApi.id));
});

test("personal MCP OAuth lost-grant notifies only the owner, and member removal cleans up personal MCP/API and policies", async t => {
  const f = await setup(t);

  // Personal MCP lost-grant email goes ONLY to the owner, never to team admins.
  const personalMcp = await addMcpServer(f.memberActor, { name: "Owner OAuth", url: f.personalMcp.url, scope: "personal" });
  const teamMcp = await addMcpServer(f.adminActor, { name: "Team OAuth", url: f.teamMcp.url, scope: "team" });
  assert.ok(personalMcp.ok && teamMcp.ok);

  const sentTo: string[] = [];
  const prevResend = process.env.RESEND_API_KEY;
  const prevDomain = process.env.RESEND_EMAIL_DOMAIN;
  const prevUrl = process.env.BETTER_AUTH_URL;
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.RESEND_EMAIL_DOMAIN = "example.test";
  process.env.BETTER_AUTH_URL = "https://waka.example";
  t.after(() => {
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
    if (prevDomain === undefined) delete process.env.RESEND_EMAIL_DOMAIN;
    else process.env.RESEND_EMAIL_DOMAIN = prevDomain;
    if (prevUrl === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = prevUrl;
  });
  const ownerEmail = `owner-${randomUUID().slice(0, 8)}@example.org`;
  const adminEmail = `admin-${randomUUID().slice(0, 8)}@example.org`;
  await db.update(tables.user).set({ email: ownerEmail, emailVerified: true }).where(eq(tables.user.id, f.memberUser));
  await db.update(tables.user).set({ email: adminEmail, emailVerified: true }).where(eq(tables.user.id, f.userId));
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { to?: string[] };
    if (Array.isArray(body.to)) sentTo.push(...body.to);
    return new Response(JSON.stringify({ id: "email-1" }), { status: 200, headers: { "content-type": "application/json" } });
  });

  await notifyMcpSignInLost(f.orgId, personalMcp.server.id, "/org/integrations");
  assert.deepEqual(sentTo, [ownerEmail]);
  assert.ok(!sentTo.includes(adminEmail));

  // Add personal API + tool policies for member, then delete member → personal MCP, personal API, and policies all deleted; team MCP stays.
  f.login(f.memberUser);
  const personalApi = (await (await apiList.POST(req({
    name: "Owner API", authType: "bearer", allowedMethods: ["GET"], baseUrl: "https://1.1.1.1/owner", credentials: { secret: randomUUID() }, scope: "personal",
  }), params({ orgId: f.orgId }))).json()).api;

  await toolPolicyStore({ organizationId: f.orgId, source: "mcp", targetId: personalMcp.server.id }).save(f.memberUser, [{ actionId: "my_lookup", mode: "ask" }]);
  await toolPolicyStore({ organizationId: f.orgId, source: "custom_api", targetId: personalApi.id }).save(f.memberUser, [{ actionId: "GET", mode: "ask" }]);

  await deleteUserDatabaseRecords({
    userId: f.memberUser,
    email: ownerEmail,
    keptMemberships: [{ organizationId: f.orgId, memberIds: [f.memberRow.id], waUserId: null }],
    waUserIds: [],
  });

  assert.equal(await db.query.mcpServer.findFirst({ where: { id: personalMcp.server.id } }), undefined);
  assert.equal(await db.query.customApi.findFirst({ where: { id: personalApi.id } }), undefined);
  assert.equal((await db.query.serviceToolPolicy.findMany({ where: { organizationId: f.orgId, targetId: personalMcp.server.id } })).length, 0);
  assert.equal((await db.query.serviceToolPolicy.findMany({ where: { organizationId: f.orgId, targetId: personalApi.id } })).length, 0);
  assert.ok(await db.query.mcpServer.findFirst({ where: { id: teamMcp.server.id } }), "team MCP server stays intact");
});
