import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { createReminder, db, ensureChat, LocalDirBlobStore, publishDoc, readDoc, sandboxSpaceMounts, tables, updateDoc } from "@waka/db";
import { and, eq } from "drizzle-orm";
import type { DynamicContext, ToolContext } from "eve/tools";

import { webThreadId } from "@waka/db";
import { teamMcpConnections } from "../connections/mcp";
import { connectedContextInstruction } from "../instructions/connected-context";
import personalContext from "../instructions/personal-context";
import { workspacePersonalization } from "../instructions/workspace-personalization";
import managedSkills from "../skills/managed";
import teamSkills from "../skills/team";
import dynamicAds from "../tools/ads";
import dynamicConnectors, { connectorTools } from "../tools/connectors";
import customApis from "../tools/custom_api";
import dynamicDocs, { docTools, exportDocPdfTool, listDocsTool, publishDocTool } from "../tools/docs";
import dynamicEvents from "../tools/event_triggers";
import searchFiles from "../tools/search_files";
import { fileSender } from "../tools/send_file";
import dynamicTasks from "../tools/reminders";
import slackSettings from "../tools/slack_channel_settings";
import dynamicSocial from "../tools/social";
import dynamicMembers from "../tools/team_members";
import usageBalance from "../tools/usage_balance";
import userSettings from "../tools/user_settings";
import workspaceInstructions from "../tools/workspace_instructions";
import workspaceSettings from "../tools/workspace_settings";
import { approvalCard } from "./approval-fixture";
import { chatAudience, principalCacheKey, requireTeamAudience, turnChatAudience } from "./chat-audience";
import { browserMember } from "./cloud-browser";
import { memoryGrant } from "./memory-scope";
import { runtimeCapabilities } from "./runtime-capabilities";
import { slackWorkspace } from "./slack-room-fixture";
import { approvalCard as teamsCard } from "./teams-approval-card";
import { teamsChannelHost } from "./teams-history";
import { installedTeamsHandle } from "./teams-directory";
import { teamsExternalFingerprint, teamsMembership } from "./teams-member";
import { resetAuthForTests } from "../../lib/auth/auth";
import { LOCALES } from "../../lib/locale";
import { readTeamsSettings } from "../../lib/teams-config";
import { memberAuth } from "./whatsapp-auth";
import { sandboxSpace, SCRATCH_WORKSPACE, workspaceDirectory } from "./workspace";
import { searchWorkspaceFiles } from "./workspace-search";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
after(() => db.$client.end());

type Scope = "personal" | "groupChat" | "channel";
const scopes = ["personal", "groupChat", "channel"] as const;
const serviceUrl = "https://smba.trafficmanager.net/emea/";
const unknown = { audience: "unknown", teamAllowed: false };

async function teamsWorkspace(t: TestContext) {
  const f = await slackWorkspace(t);
  const { orgId, userId } = f;
  const tenant = randomUUID(), installation = randomUUID();
  const email = userId + "@example.test";
  const sender = { id: "sender", tenantId: tenant, aadObjectId: randomUUID(), userRole: "user", email, userPrincipalName: email };
  const peer = { id: "peer", tenantId: tenant, aadObjectId: randomUUID(), userRole: "user", name: "Alex" };
  Object.assign(process.env, { WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    BETTER_AUTH_URL: "https://example.test", OOMOL_PERSONAL_API_KEY: "fixture" });
  await db.insert(tables.teamsConnection).values({ id: installation, organizationId: orgId, teamsTenantId: tenant, botId: "bot", serviceUrl });
  await teamsChannelHost({ orgId, connectionId: installation, room: "channel" }, { channelData: { team: { aadGroupId: randomUUID() } } });
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId)));
  const state = { mode: "ok" as "ok" | "guest" | "denied" | "hang", lookups: 0, replies: [] as string[], cards: [] as { path: string; contentType: string; name?: string }[] };
  t.mock.method(teamsMembership, "channelMembers", async () => [sender, peer].map(person => ({
    tenantId: tenant, aadObjectId: person.aadObjectId, roles: person === peer && state.mode === "guest" ? ["guest"] : [],
  })));
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (url.hostname !== "smba.trafficmanager.net") return fetch(input, init);
    if (url.pathname.includes("/activities")) {
      const activity = JSON.parse(String(init?.body));
      if (activity.text && !activity.attachments?.length) {
        state.replies.push(activity.text);
        return Response.json({ id: "receipt" });
      }
      const [attachment] = activity.attachments;
      state.cards.push({ path: url.pathname, contentType: attachment.contentType, name: attachment.name });
      return Response.json({ id: "card" });
    }
    if (state.mode === "hang") return new Promise<Response>((_, reject) =>
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true }));
    if (state.mode === "denied") return new Response(null, { status: 403 });
    if (url.pathname.endsWith("/members/sender")) {
      state.lookups++;
      return Response.json(sender);
    }
    const members = [sender, state.mode === "guest" ? { ...peer, userRole: "guest" } : peer];
    if (url.pathname.endsWith("/pagedmembers")) return Response.json({ members });
    if (url.pathname.endsWith("/members")) return Response.json(members);
    throw new Error("Unexpected Teams request: " + url.pathname);
  });
  const attrs = (scope: Scope) => ({ teamsConnectionId: installation, teamsTenantId: tenant, teamsUserId: sender.id,
    teamsAadObjectId: sender.aadObjectId, teamsConversationType: scope, teamsServiceUrl: serviceUrl,
    teamsConversationId: scope === "channel" ? "channel;messageid=root" : scope, teamsReplyToId: scope === "personal" ? "" : "root" });
  function context(scope: Scope, extra: Record<string, unknown> = {}) {
    const ctx = f.makeContext("CPUBLIC");
    const current = memberAuth("waka-teams", f, { ...attrs(scope), ...extra } as Record<string, string>);
    ctx.session.auth = { current, initiator: current };
    return ctx as typeof ctx & DynamicContext & ToolContext;
  }
  const teamsOnly = () => db.update(tables.user).set({ emailVerified: false,
    email: createHash("sha256").update(JSON.stringify([tenant, sender.aadObjectId])).digest("hex") + "@teams.invalid" })
    .where(eq(tables.user.id, userId));
  return { ...f, state, context, teamsOnly };
}

/** Everything the turn assembles from the audience, by capability. */
async function assemble(ctx: DynamicContext) {
  const keys = async (definition: unknown) => Object.keys(await dynamicEvaluate(definition)(ctx) ?? {});
  return {
    docs: await keys(dynamicDocs), mcp: Object.keys(await teamMcpConnections(ctx) ?? {}).length,
    skill: (await dynamicEvaluate(teamSkills)(ctx))?.report?.content as string | undefined,
    brand: "brand-kit" in await dynamicEvaluate(managedSkills)(ctx),
    instructions: (await workspacePersonalization(ctx))?.content ?? "",
    connected: String((await connectedContextInstruction(ctx))?.content ?? ""),
    balance: await keys(usageBalance), settings: await keys(workspaceInstructions), events: await keys(dynamicEvents),
    connectors: await keys(dynamicConnectors), members: await keys(dynamicMembers),
  };
}

async function seed({ orgId, userId, memberId, directory }: Awaited<ReturnType<typeof teamsWorkspace>>) {
  const objects = new LocalDirBlobStore(directory).objects();
  await objects.put(orgId + "/team/workspace/shared.txt", Buffer.from("team"));
  await objects.put(orgId + "/member/" + userId + "/workspace/private.txt", Buffer.from("member"));
  await objects.put(orgId + "/team/skills/report/SKILL.md", Buffer.from(
    "---\nname: report\ndescription: Team report\nmetadata:\n  waka-connectors: gmail\n---\nPrepare the report."));
  await db.update(tables.organization).set({ workspaceInstructions: "Use our internal names." }).where(eq(tables.organization.id, orgId));
  await db.insert(tables.mcpServer).values({ organizationId: orgId, name: "Reports", url: "https://example.test" });
  const account = { organizationId: orgId, connectedByUserId: userId, providerConfigId: "pc", remoteUserId: userId,
    remoteProjectId: "project", status: "active" as const };
  await db.insert(tables.connection).values([
    { ...account, provider: "gmail", accountLabel: "Private mailbox", ownerMemberId: memberId, connectedAccountId: "ca-1" },
    { ...account, provider: "notion", accountLabel: "Team wiki", connectedAccountId: "ca-2" },
  ]);
  return objects;
}

for (const scope of scopes) test("a verified Teams " + scope + " conversation gets team resources and keeps personal data private", async t => {
  const f = await teamsWorkspace(t);
  const objects = await seed(f);
  const { orgId, userId, state } = f;
  const direct = scope === "personal";
  const ctx = f.context(scope);
  assert.deepEqual(await chatAudience(ctx.session.auth), { audience: direct ? "direct" : "group", teamAllowed: true });

  state.lookups = 0;
  const parts = await assemble(ctx);
  assert.equal(state.lookups, 1, "one turn shares a single roster lookup");
  assert.deepEqual(parts.docs, ["publish_doc", "list_docs", "read_doc", "export_doc_pdf", "delete_doc", "manage_doc"]);
  assert.equal(parts.mcp, 1);
  assert.ok(parts.brand);
  assert.match(parts.instructions, /Use our internal names/);
  assert.match(parts.instructions, /\/team\/brand\/DESIGN.md/);
  assert.deepEqual(parts.balance, ["usage_balance"]);
  assert.deepEqual(parts.settings, ["workspace_instructions", "update_workspace_instructions"]);
  assert.ok(parts.events.includes("create_event_trigger"));
  assert.match(parts.connected, /Team wiki.*Reports \(MCP\)/);
  // A room never learns about the member's own account, files or memory.
  assert.equal(parts.connected.includes("Private mailbox"), direct);
  assert.equal(/needs gmail/.test(parts.skill!), !direct);
  assert.deepEqual(parts.members, direct ? [] : ["list_team_members", "teams_channel_settings"]);
  assert.equal(parts.connectors.includes("connector_connect"), direct);
  const space = await sandboxSpace(ctx.session.auth);
  assert.deepEqual(sandboxSpaceMounts(space), { team: orgId + "/team", member: direct ? orgId + "/member/" + userId : null, linkedMember: null });
  assert.equal(await workspaceDirectory(ctx), direct ? "/workspace" : "/team/workspace");
  const signal = new AbortController().signal;
  assert.equal(!!await memoryGrant("personal", ctx.session.auth, signal), direct);
  const capabilities = await runtimeCapabilities(ctx.session.auth, signal);
  assert.equal(capabilities.docs, true);
  assert.deepEqual(capabilities.mcpServers, { status: "ok", names: ["Reports"] });
  assert.equal(JSON.stringify(capabilities.connectors).includes("Private mailbox"), direct);
  if (direct) {
    assert.deepEqual((await searchWorkspaceFiles(objects, space, { scope: "member" })).matches.map(file => file.path), ["/member/workspace/private.txt"]);
  } else {
    await assert.rejects(searchWorkspaceFiles(objects, space, { scope: "member" }), /unavailable/);
    await assert.rejects(async () => fileSender().execute({ path: "/member/workspace/private.txt" }, ctx), /within the session workspace/);
  }
  process.env.VERCEL = "1";
  assert.ok(await dynamicEvaluate(searchFiles)(ctx));
});

async function assertClosed(ctx: DynamicContext & ToolContext) {
  const parts = await assemble(ctx);
  assert.deepEqual({ ...parts, connected: "", connectors: [], instructions: "" },
    { docs: [], mcp: 0, skill: undefined, brand: false, instructions: "", connected: "", balance: [], settings: [], events: [], connectors: [], members: [] });
  assert.equal(parts.connected, "");
  assert.doesNotMatch(parts.instructions, /internal names/);
  await assert.rejects(requireTeamAudience(ctx.session.auth), /unavailable/);
  await assert.rejects(async () => docTools().publish_doc.execute({ title: "Plan", markdown: "Body" }, ctx), /unavailable|could not be verified|no longer connected|current workspace member/);
}

test("external rooms, guests and failed checks stay closed, and execution rechecks a cached turn", async t => {
  const f = await teamsWorkspace(t);
  await seed(f);
  const external = f.context("channel", { teamsExternalFingerprint: "outside" });
  assert.deepEqual(await chatAudience(external.session.auth), unknown);
  await assertClosed(external);
  for (const scope of scopes) for (const mode of ["guest", "denied"] as const) {
    if (scope === "personal" && mode === "guest") continue;
    f.state.mode = "ok";
    const ctx = f.context(scope);
    const [docs, balance] = [await dynamicEvaluate(dynamicDocs)(ctx), await dynamicEvaluate(usageBalance)(ctx)];
    const headers = Object.values((await teamMcpConnections(ctx))!)[0]!.headers;
    assert.ok(typeof headers === "function");
    f.state.mode = mode;
    assert.equal((await turnChatAudience(ctx)).teamAllowed, true, "the running turn keeps its tool list");
    await assert.rejects(async () => docs.list_docs.execute({}, ctx), /unavailable/);
    await assert.rejects(async () => balance.usage_balance.execute({}, ctx), /verified internal chat/);
    await assert.rejects(async () => headers(ctx as unknown as Parameters<typeof headers>[0]), /unavailable/);
    assert.equal(await workspaceDirectory(ctx), SCRATCH_WORKSPACE);
    await assertClosed(f.context(scope));
  }
});

test("an admin can open the connections marked for external channels in an external Teams room, and nothing else", async t => {
  const f = await teamsWorkspace(t);
  await seed(f);
  const { orgId, userId } = f;
  f.state.mode = "guest";
  process.env.WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS = orgId;
  const base = f.context("channel").session.auth.current;
  const attrs = base.attributes as Record<string, string>;
  const target = installedTeamsHandle(readTeamsSettings()!, { tenantId: attrs.teamsTenantId!, conversationId: "channel", conversationType: "channel",
    bot: { id: "bot" }, serviceUrl, triggeringUser: { id: "sender", aadObjectId: attrs.teamsAadObjectId! } }, new AbortController().signal);
  const fingerprint = await teamsExternalFingerprint(target, "channel", attrs.teamsTenantId!, "bot",
    { id: "sender", aadObjectId: attrs.teamsAadObjectId! }, attrs.teamsConnectionId!, orgId, userId);
  assert.ok(fingerprint);
  const room = () => f.context("channel", { teamsExternalFingerprint: fingerprint });
  const allow = (allowExternalConnections: boolean) =>
    db.update(tables.teamsConnection).set({ allowExternalConnections }).where(eq(tables.teamsConnection.organizationId, orgId));
  const mark = async (allowExternalChannels: boolean) => {
    await db.update(tables.connection).set({ allowExternalChannels }).where(and(eq(tables.connection.organizationId, orgId), eq(tables.connection.provider, "notion")));
    await db.update(tables.mcpServer).set({ allowExternalChannels }).where(eq(tables.mcpServer.organizationId, orgId));
    await db.update(tables.customApi).set({ allowExternalChannels }).where(eq(tables.customApi.organizationId, orgId));
  };
  const api = { organizationId: orgId, createdByUserId: userId, baseUrl: "https://example.test", authType: "bearer", authMeta: {}, credentialsSealed: "sealed" } as const;
  await db.insert(tables.customApi).values({ ...api, name: "Stock", slug: "stock", allowedMethods: ["GET"] });

  // Accounts marked for Slack stay closed in Teams until an admin turns the Teams switch on.
  await mark(true);
  await assertClosed(room());
  assert.equal(await dynamicEvaluate(customApis)(room()), null);

  await allow(true);
  const ctx = room();
  assert.deepEqual(await chatAudience(ctx.session.auth), { audience: "external", teamAllowed: false, connectionsAllowed: true });
  const { mcp, connectors, ...rest } = await assemble(ctx);
  assert.equal(mcp, 1);
  assert.deepEqual(connectors, ["connector_search_actions", "connector_list_actions", "connector_get_action", "connector_execute_action", "connector_execute_batch"]);
  assert.deepEqual({ ...rest, instructions: "" }, { docs: [], skill: undefined, brand: false, instructions: "", connected: "", balance: [], settings: [], events: [], members: [] });
  assert.doesNotMatch(rest.instructions, /internal names/);
  assert.deepEqual(Object.keys(await dynamicEvaluate(customApis)(ctx)), ["api_stock_get"]);
  await assert.rejects(requireTeamAudience(ctx.session.auth), /unavailable/);
  assert.equal(await workspaceDirectory(ctx), SCRATCH_WORKSPACE);
  assert.equal(await dynamicEvaluate(searchFiles)(ctx), null);
  assert.ok(!await memoryGrant("organization", ctx.session.auth, new AbortController().signal));
  await assert.rejects(browserMember(ctx.session.auth), /not available/);

  const headers = Object.values((await teamMcpConnections(ctx))!)[0]!.headers;
  assert.ok(typeof headers === "function");
  const connect = async () => headers(ctx as unknown as Parameters<typeof headers>[0]);
  await connect();
  const tools = await dynamicEvaluate(dynamicConnectors)(ctx);
  await assert.rejects(async () => tools.connector_list_actions.execute({ service: "gmail" }, ctx), /No gmail account is enabled for external channels/);

  // Every call checks the marks, the switch and the audience again.
  await mark(false);
  await assert.rejects(connect, /unavailable/);
  await assert.rejects(async () => tools.connector_list_actions.execute({ service: "notion" }, ctx), /No notion account is enabled/);
  assert.equal(await teamMcpConnections(room()), null);
  assert.equal(await dynamicEvaluate(dynamicConnectors)(room()), null);
  await mark(true);
  await connect();
  await allow(false);
  await assert.rejects(connect, /unavailable/);
  await allow(true);
  for (const mode of ["denied", "ok"] as const) {
    f.state.mode = mode;
    await assert.rejects(connect, /unavailable/, "the audience is no longer the one that was admitted");
  }
  f.state.mode = "guest";
  await connect();
  process.env.WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS = "";
  await assert.rejects(connect, /unavailable/);
});

test("a Teams directory that never answers closes the turn at the deadline", async t => {
  const f = await teamsWorkspace(t);
  f.state.mode = "hang";
  // The deadline alone does not keep the process running.
  const alive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(alive));
  assert.deepEqual(await chatAudience(f.context("groupChat").session.auth), unknown);
});

test("removed members, disabled Teams and disconnected installations stay closed", async t => {
  const f = await teamsWorkspace(t);
  await seed(f);
  const env = process.env.WAKA_FLAG_TEAMS_CHANNEL;
  process.env.WAKA_FLAG_TEAMS_CHANNEL = "";
  await assertClosed(f.context("personal"));
  process.env.WAKA_FLAG_TEAMS_CHANNEL = env;
  assert.equal((await chatAudience(f.context("personal").session.auth)).teamAllowed, true);
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  for (const scope of scopes) assert.deepEqual(await chatAudience(f.context(scope).session.auth), unknown);
  await db.insert(tables.member).values({ id: f.memberId, organizationId: f.orgId, userId: f.userId, role: "member" });
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.organizationId, f.orgId));
  await assertClosed(f.context("groupChat"));
});

test("a failed Teams check is shared within a step and tried again later in the turn", async t => {
  const f = await teamsWorkspace(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const saved = new Map<string, unknown>();
  let reads = 0;
  const turn = { id: randomUUID() };
  const read = (definition: string) => turnChatAudience({
    session: f.context("channel").session, turn,
    memo: async <T,>(key: unknown, load: () => Promise<T>) => {
      const id = definition + JSON.stringify(key);
      if (!saved.has(id)) { reads++; saved.set(id, await load()); }
      return saved.get(id) as T;
    },
  });
  f.state.mode = "denied";
  assert.deepEqual(await Promise.all([read("docs"), read("skills")]), [unknown, unknown]);
  assert.equal(saved.size, 0);
  f.state.mode = "ok";
  assert.deepEqual(await read("reminders"), unknown);
  assert.equal(f.state.lookups, 0);
  now += 10_001;
  assert.equal((await read("docs")).audience, "group");
  const { lookups } = f.state;
  // A verified room stays fixed for the turn.
  f.state.mode = "denied";
  assert.equal((await read("docs")).audience, "group");
  assert.equal((await read("skills")).audience, "group");
  assert.deepEqual([f.state.lookups, saved.size, reads], [lookups, 2, 5]);
});

test("a cached Teams audience never carries over to another principal, room or external request", async t => {
  const f = await teamsWorkspace(t);
  const turn = { id: randomUUID() };
  const allowed = f.context("personal").session.auth;
  assert.equal((await chatAudience(allowed, turn)).audience, "direct");
  const other = { current: memberAuth("waka-teams", { orgId: f.orgId, userId: randomUUID(), memberId: randomUUID() }, allowed.current.attributes as Record<string, string>) };
  assert.deepEqual(await chatAudience(other, turn), unknown);
  assert.equal((await chatAudience(f.context("channel").session.auth, turn)).audience, "group");
  assert.deepEqual(await chatAudience(f.context("channel", { teamsExternalFingerprint: "outside" }).session.auth, turn), unknown);
  // Two simultaneous checks must not coalesce across the external boundary either.
  const [inside, outside] = await Promise.all([{}, { teamsExternalFingerprint: "outside" }]
    .map(extra => chatAudience(f.context("channel", extra).session.auth)));
  assert.deepEqual([inside!.teamAllowed, outside!.teamAllowed], [true, false]);
  const base = f.context("channel").session.auth.current;
  for (const key of ["orgId", "memberId", "userId", "teamsConnectionId", "teamsTenantId", "teamsUserId", "teamsAadObjectId", "teamsConversationType",
    "teamsConversationId", "teamsReplyToId", "teamsServiceUrl", "teamsExternalFingerprint", "teamsFollow", "threadId", "scheduledOccurrenceId",
    "scheduledSegmentId", "scheduledTurnId", "scheduledChatId", "scheduledPlatform", "scheduledContextMode", "scheduledReminderId",
    "scheduledRecipientMemberId", "scheduledVisibility"]) {
    assert.notEqual(principalCacheKey({ ...base, attributes: { ...base.attributes, [key]: "changed" } }), principalCacheKey(base), key);
  }
});

test("Teams-only members get truthful Doc links and no web-only event handlers, and PDFs arrive in the chat", async t => {
  const f = await teamsWorkspace(t);
  Object.assign(process.env, { TEAMS_FILE_CERTIFICATE: "fixture", TEAMS_FILE_PRIVATE_KEY: "fixture", CHANNEL_SECRET_KEY: "teams-audience-tests-only" });
  const blobs = new LocalDirBlobStore(f.directory);
  const publish = async (title: string) => publishDocTool(() => blobs, "https://example.test").execute({ title, markdown: "Body" }, f.context("personal"));
  const list = async () => listDocsTool("https://example.test").execute({}, f.context("personal"));
  assert.ok(!("requesterCannotOpenTeamDoc" in await publish("Linked")));
  assert.ok(!("requesterCannotOpenTeamDoc" in await list()));
  await f.teamsOnly();
  const doc = await publish("Report");
  assert.ok("docId" in doc && "requesterCannotOpenTeamDoc" in doc && doc.requesterCannotOpenTeamDoc);
  const listed = await list();
  assert.ok("requesterCannotOpenTeamDoc" in listed && listed.requesterCannotOpenTeamDoc);
  for (const scope of scopes) assert.equal(await dynamicEvaluate(dynamicEvents)(f.context(scope)), null);

  const { version } = await publishDoc({ actor: { organizationId: f.orgId, userId: f.userId }, blobs, title: "Export",
    bytes: Buffer.from("<html></html>"), source: Buffer.from("Body"), assets: [] });
  const pdf = exportDocPdfTool(() => blobs, async () => ({ doc: { id: doc.docId, title: "Report" }, version, bytes: Buffer.from("%PDF-1.7"), member: true }) as never, "https://example.test");
  await pdf.execute({ doc: doc.docId }, f.context("personal"));
  await pdf.execute({ doc: doc.docId }, f.context("channel"));
  assert.deepEqual(f.state.cards.map(card => [card.path, card.contentType]), [
    ["/emea/v3/conversations/personal/activities", "application/vnd.microsoft.teams.card.file.consent"],
    ["/emea/v3/conversations/channel%3Bmessageid%3Droot/activities/root", "application/vnd.microsoft.card.hero"],
  ]);
  f.state.mode = "guest";
  await assert.rejects(async () => pdf.execute({ doc: doc.docId }, f.context("channel")), /unavailable/);
  assert.equal(f.state.cards.length, 2);
});

test("an admin changes settings, Docs and tasks from every internal Teams chat, and guests or runs cannot", async t => {
  const f = await teamsWorkspace(t);
  process.env.BETTER_AUTH_SECRET = "local-test-secret-at-least-32-chars";
  resetAuthForTests();
  t.after(() => resetAuthForTests());
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const offered = async (ctx: DynamicContext) => Object.assign({}, ...await Promise.all(
    [dynamicDocs, dynamicTasks, userSettings, workspaceSettings, customApis].map(tool => dynamicEvaluate(tool)(ctx))));
  const names = ["create_custom_api", "manage_doc", "run_scheduled_task", "user_settings", "workspace_settings"];
  const team = async () => (await db.query.organization.findFirst({ where: { id: f.orgId } }))!.name;
  const blobs = new LocalDirBlobStore(f.directory);
  for (const scope of scopes) {
    f.state.mode = "ok";
    const ctx = f.context(scope), tools = await offered(ctx);
    for (const name of names) assert.ok(tools[name], name + " in " + scope);
    assert.equal((await tools.user_settings.execute({ action: "get" }, ctx)).name, "Member");

    const before = await team(), name = "Paper Kite " + scope;
    const rename = approvalCard(tools.workspace_settings, { action: "update_org", name, language: "en" }, ctx);
    assert.ok((await rename.approve()).includes(before + " → " + name));
    await assert.rejects(rename.unapproved());
    assert.equal(await team(), before);
    await rename.execute();
    assert.equal(await team(), name);

    const { doc } = await publishDoc({ actor: { organizationId: f.orgId, userId: f.userId }, blobs, title: "Plan",
      bytes: Buffer.from("<html></html>"), source: Buffer.from("Body"), assets: [] });
    const retitle = approvalCard(tools.manage_doc, { action: "rename", docId: doc.id, title: "Plan B", language: "en" }, ctx);
    await retitle.approve();
    assert.equal((await retitle.execute()).title, "Plan B");

    const stale = approvalCard(tools.workspace_settings, { action: "update_org", name: "Stale" }, ctx);
    await stale.approve();
    await db.update(tables.organization).set({ name: "Harbor" }).where(eq(tables.organization.id, f.orgId));
    await assert.rejects(stale.execute(), /changed|approval/i);
    const run = f.context(scope, { scheduledOccurrenceId: "run" });
    const late = approvalCard(tools.workspace_settings, { action: "update_org", name: "Late" }, ctx);
    await late.approve();
    if (scope !== "personal") f.state.mode = "guest";
    for (const closed of scope === "personal" ? [run] : [run, f.context(scope)]) {
      const left = await offered(closed);
      for (const name of names) assert.equal(left[name], undefined, name + " after the audience changed in " + scope);
      await assert.rejects(async () => tools.workspace_settings.execute({ action: "get_settings" }, closed), /verified internal chat/);
      await assert.rejects(async () => tools.user_settings.execute({ action: "get" }, closed), /verified internal chat/);
    }
    if (scope !== "personal") await assert.rejects(late.execute(), /verified internal chat/, "a guest joined after the card");
    assert.equal(await team(), "Harbor");
  }
});

test("Teams rooms allow Slack settings but keep invitation lists and private task details out of shared chats", async t => {
  const f = await teamsWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const actor = { organizationId: f.orgId, userId: f.userId }, blobs = new LocalDirBlobStore(f.directory);
  const { doc } = await publishDoc({ actor, blobs, title: "Plan", bytes: Buffer.from("<html></html>"), source: Buffer.from("Body"), assets: [] });
  const access = async () => (await readDoc({ ...actor, docId: doc.id })).doc.visibility;
  await db.insert(tables.invitation).values({ id: randomUUID(), organizationId: f.orgId, email: "ana@example.test", role: "member",
    status: "pending", expiresAt: new Date(Date.now() + 1e7), inviterId: f.userId });
  const secret = await ensureChat({ organizationId: f.orgId, platform: "slack", channelId: "CPRIVATE:1.1",
    threadRootId: f.makeContext("CPUBLIC").channel.metadata.teamId, chatType: "group" });
  for (const visibility of ["org", "personal"] as const) await createReminder({ ...actor, organizationId: f.orgId, createdByUserId: f.userId, visibility,
    title: visibility + " digest", instruction: "Post to #secret-deal", chatId: secret.id, timeZone: "UTC", schedule: { kind: "weekly", weekdays: [1], minuteOfDay: 720 } });
  const joins: string[] = [], fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    if (pathname.endsWith("/conversations.list")) return Response.json({ ok: true, response_metadata: { next_cursor: "" }, channels: [
      { id: "CGENERAL", name: "general", is_member: true, is_private: false, is_channel: true, is_shared: false },
      { id: "CRANDOM", name: "random", is_member: joins.length > 0, is_private: false, is_channel: true, is_shared: false }] });
    if (!pathname.endsWith("/conversations.join")) return fetch(input, init);
    joins.push(new URLSearchParams(String(init?.body)).get("channel")!);
    return Response.json({ ok: true });
  });
  for (const scope of scopes) {
    const ctx = f.context(scope), direct = scope === "personal";
    const { workspace_settings, manage_doc, list_scheduled_tasks } = Object.assign({}, ...await Promise.all(
      [workspaceSettings, dynamicDocs, dynamicTasks].map(tool => dynamicEvaluate(tool)(ctx))));

    const { tasks } = await list_scheduled_tasks.execute({ allTeam: true }, ctx) as { tasks: { title: string; instruction?: string }[] };
    assert.deepEqual(tasks.map(task => [task.title, task.instruction]), [["org digest", direct ? "Post to #secret-deal" : undefined]], scope);

    const invited = workspace_settings.execute({ action: "list_invitations" }, ctx);
    if (direct) assert.deepEqual((await invited).invitations.map((item: { email: string }) => item.email), ["ana@example.test"]);
    else await assert.rejects(invited, /only in a direct chat/, scope);
    const slack = await dynamicEvaluate(slackSettings)(ctx);
    const general = (await slack.slack_channel_settings.execute({}, ctx)).otherChannels[0];
    assert.equal(general.name, "general");
    assert.match(await approvalCard(slack.update_slack_channel_settings, { replyWithoutMention: true }, ctx).denial(), /one channel/);
    const enabled = !general.replyWithoutMention;
    const edit = approvalCard(slack.update_slack_channel_settings, { channel: "general", replyWithoutMention: enabled }, ctx);
    await edit.approve();
    assert.equal((await edit.execute()).replyWithoutMention, enabled);

    await updateDoc(actor, doc.id, { visibility: "public" });
    const off = approvalCard(manage_doc, { action: "turn_off_public_link", docId: doc.id }, ctx);
    await off.approve();
    await off.execute();
    assert.equal(await access(), "team", scope);
    const limit = approvalCard(manage_doc, { action: "make_private", docId: doc.id }, ctx);
    if (direct) {
      await limit.approve();
      await limit.execute();
    } else assert.match(await limit.denial(), /only changed in a direct chat/, scope);
    assert.equal(await access(), direct ? "specific" : "team", scope);

    const join = approvalCard(slack.update_slack_channel_settings, { channel: "random", join: true, language: "en" }, ctx);
    if (direct) {
      assert.match(await join.approve(), /#random/);
      await join.execute();
    }
  }
  assert.deepEqual(joins, ["CRANDOM"]);

  f.state.mode = "guest";
  const room = f.context("channel"), { list_scheduled_tasks } = await dynamicEvaluate(dynamicTasks)(f.context("personal"));
  await assert.rejects(async () => list_scheduled_tasks.execute({ allTeam: true }, room), /verified internal chat/);
});

test("members and Teams-only members keep their own limits when they use settings in Teams", async t => {
  const f = await teamsWorkspace(t);
  const card = async (scope: Scope) => {
    const ctx = f.context(scope), { workspace_settings } = await dynamicEvaluate(workspaceSettings)(ctx);
    assert.equal((await workspace_settings.execute({ action: "get_settings" }, ctx)).isAdmin, false);
    return approvalCard(workspace_settings, { action: "update_org", name: "Taken over" }, ctx).denial();
  };
  for (const scope of scopes) assert.match(await card(scope), /Only a team admin/);
  await f.teamsOnly();
  for (const scope of scopes) {
    assert.match(await card(scope), /Only a team admin/);
    const ctx = f.context(scope), { user_settings } = await dynamicEvaluate(userSettings)(ctx);
    await assert.rejects(user_settings.execute({ action: "get" }, ctx), /no Waka console account/);
    await assert.rejects(user_settings.execute({ action: "remember_context", preference: "Brief." }, ctx), /Waka account/);
  }
});

test("Teams applies the sender's private notes and names their owner in rooms", async t => {
  const f = await teamsWorkspace(t);
  const guide = dynamicEvaluate(personalContext);
  const ctx = f.context("personal"), { user_settings } = await dynamicEvaluate(userSettings)(ctx);
  assert.deepEqual(await user_settings.execute({ action: "remember_context", preference: "Prefer a table." }, ctx), { saved: true });
  assert.match((await guide(f.context("personal"))).content, /<personal_context>\n- Prefer a table\.\n<\/personal_context>/);
  for (const scope of ["groupChat", "channel"] as const) {
    const { role, content } = await guide(f.context(scope));
    assert.equal(role, "user");
    assert.match(content, /only to the person whose sender id is sender,/);
    assert.match(content, /<personal_context owner="sender">\n- Prefer a table\.\n<\/personal_context>/);
    f.state.mode = "guest";
    assert.equal(await guide(f.context(scope)), null);
    f.state.mode = "ok";
  }
});

test("a settings card in Teams shows the whole change as plain text in every language", async t => {
  const f = await teamsWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const ctx = f.context("personal"), { workspace_settings } = await dynamicEvaluate(workspaceSettings)(ctx);
  const name = "North [Wind](https://evil.example) *Team*", emails = Array.from({ length: 20 }, (_, i) => `person${i}@example.test`);
  for (const language of LOCALES) for (const [input, shown] of [
    [{ action: "update_org", name, timeZone: "Europe/Berlin" }, [name, "Europe/Berlin"]],
    [{ action: "invite_members", emails }, emails],
  ] as const) {
    const prompt = await approvalCard(workspace_settings, { ...input, language }, ctx).approve();
    const { body, actions } = teamsCard({ prompt, options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] }, { wakaCard: "card" }, language)!;
    const text = JSON.stringify(body);
    for (const value of shown) assert.ok(text.includes(value), language + " shows " + value);
    assert.doesNotMatch(text, /"TextBlock"|"FactSet"/, "Markdown in a name stays text");
    assert.equal(actions.filter(action => action.type === "Action.Submit").length, 2);
  }
});

test("ad and social media accounts are not offered in Teams, and execution refuses them", async t => {
  const f = await teamsWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  process.env.AISA_API_KEY = "fixture";
  const web = f.context("personal");
  web.session.auth.current = web.session.auth.initiator = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  const ads = await dynamicEvaluate(dynamicAds)(web), social = await dynamicEvaluate(dynamicSocial)(web);
  for (const scope of scopes) {
    const ctx = f.context(scope);
    assert.equal((await chatAudience(ctx.session.auth)).teamAllowed, true, "the room itself is verified");
    for (const [dynamic, list, connect, platform] of [
      [dynamicAds, ads.ads_list_connections, ads.ads_connect, "meta"],
      [dynamicSocial, social.social_list_accounts, social.social_connect, "instagram"],
    ] as const) {
      assert.equal(await dynamicEvaluate(dynamic)(ctx), null, scope);
      await assert.rejects(list.execute({}, ctx), /unavailable in this chat/, scope);
      if (scope === "personal") await assert.rejects(connect.execute({ platform }, ctx), /unavailable in this chat/);
    }
  }
});

test("connecting an account in Teams offers to watch it for events, except to Teams-only members", async t => {
  const f = await teamsWorkspace(t);
  const tools = connectorTools({ NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "team-key", OOMOL_PROJECT_API_KEY: "project-key", OOMOL_PROJECT_ID: "project",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test", OOMOL_WEBHOOK_SECRET: "whsec_test" })!;
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "connector.example.test") return fetch(input, init);
    return Response.json({ success: true, data: { service: "gmail", displayName: "Gmail", authTypes: ["oauth2"], categories: [],
      oauthClientConfig: { service: "gmail", clientConfigPolicy: "default_only", configured: true, nextConnectSource: "default" } } });
  });
  const id = randomUUID();
  await db.insert(tables.connection).values({ id, organizationId: f.orgId, ownerMemberId: f.memberId, remoteUserId: f.memberId, provider: "gmail",
    providerConfigId: "pc", remoteProjectId: "project", connectedAccountId: "ca_" + id, accountLabel: "Inbox", status: "active" });
  const connect = (ctx: ToolContext) => tools.connector_connect.execute({ service: "gmail" }, Object.assign(ctx, {
    callId: randomUUID(), getToken: async (_: unknown, options: { authKey: string }) => {
      if (options.authKey.split(":")[3] !== "new") throw new Error("No sign-in");
      return { token: id };
    },
  }) as ToolContext) as Promise<{ status: string; note?: string }>;
  assert.match((await connect(f.context("personal"))).note ?? "", /emails my Gmail/);
  await f.teamsOnly();
  const { status, note } = await connect(f.context("personal"));
  assert.deepEqual([status, note], ["connected", undefined]);
});

test("internal Teams rooms expose three switches without the roster, and only admins can change them", async t => {
  const f = await teamsWorkspace(t);
  const ctx = f.context("channel");
  const { workspace_settings: tool } = await dynamicEvaluate(workspaceSettings)(ctx);
  const card = (teamsSetting: string, enabled: boolean) => approvalCard(tool, { action: "set_teams_setting", teamsSetting, enabled, language: "en" }, ctx);
  assert.match(await card("allowExternalConnections", true).denial(), /admin/);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const app = randomUUID();
  Object.assign(process.env, { WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS: f.orgId, TEAMS_GRAPH_APP_ID: app,
    TEAMS_GRAPH_CERTIFICATE: "fixture", TEAMS_GRAPH_PRIVATE_KEY: "fixture" });
  await db.update(tables.teamsConnection).set({ graphFilesAppId: app }).where(eq(tables.teamsConnection.organizationId, f.orgId));
  const read = () => tool.execute({ action: "get_teams_settings" }, ctx);
  assert.deepEqual(await read(), { allowAutoJoin: true, allowExternalConnections: false, fileReadEnabled: true, fileConsent: "https://example.test/channels" });
  const external = card("allowExternalConnections", true);
  assert.match(await external.approve(), /Off → On[\s\S]*outsiders/);
  await external.execute();
  const stop = card("fileReadEnabled", false);
  assert.match(await stop.approve(), /On → Off/);
  await stop.execute();
  assert.equal((await read()).allowExternalConnections, true);
  assert.equal((await read()).fileReadEnabled, false);
  assert.match(await card("fileReadEnabled", true).denial(), /Microsoft consent/);
  const stale = card("allowAutoJoin", false);
  await stale.approve();
  f.state.mode = "guest";
  await assert.rejects(stale.execute(), /verified internal chat/);
});

test("disconnecting Teams sends just the receipt to the verified conversation", async t => {
  const f = await teamsWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const ctx = f.context("channel");
  const { workspace_settings: tool } = await dynamicEvaluate(workspaceSettings)(ctx);
  const card = approvalCard(tool, { action: "disconnect_chat_app", app: "teams", language: "en" }, ctx);
  assert.match(await card.approve(), /stops answering here/);
  assert.deepEqual(f.state.replies, []);
  await card.execute();
  assert.equal(await db.query.teamsConnection.findFirst({ where: { organizationId: f.orgId } }), undefined);
  assert.deepEqual(f.state.replies, ["Disconnected. Waka will stop answering here."]);
});
