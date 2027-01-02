import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { eq, inArray } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import {
  CONNECTION_SHARE_LIMIT, db, listConnectionAccounts, markConnectionExpired, requireRow, setConnectionToolPolicy, tables,
} from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { organizationOAuthConfigSlug } from "@waka/connector-client";

import { activeConnectedSummary, formatConnectedSummaryForPrompt } from "../../agent/lib/connected-summary";
import { approvalCard } from "../../agent/lib/approval-fixture";
import { scriptedDecisions } from "../../agent/lib/decision-fixture";
import { chatConnectionAccounts, departmentAccountsAllowed } from "../../agent/lib/connector-accounts";
import { emailAuth } from "../../agent/lib/email-auth";
import { approverMayUse } from "../../agent/lib/scheduled-consent-run";
import { scheduledToolsContext } from "../../agent/lib/scheduled-tools-fixture";
import { slackWorkspace } from "../../agent/lib/slack-room-fixture";
import { MEMBER_AUTHENTICATORS, memberAuth } from "../../agent/lib/whatsapp-auth";
import { connectorTools, taskActionReview } from "../../agent/integrations/connectors";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { DEPARTMENTS } from "../departments";
import { DICTIONARY } from "../i18n";
import { LOCALES } from "../locale";
import { offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { PATCH as chooseDepartment } from "../../app/api/orgs/[orgId]/member-department/route";
import { PATCH as confirmDepartment } from "../../app/api/orgs/[orgId]/members/[memberId]/department/route";
import { DELETE as disconnect, PATCH as change } from "../../app/api/orgs/[orgId]/connectors/[service]/accounts/[id]/route";
import { GET as readTools, PATCH as saveTools } from "../../app/api/orgs/[orgId]/connectors/[service]/accounts/[id]/tools/route";
import { chatConnectSummary, listConnectorCatalog, listServiceAccounts, setOomolProjectClientForTests, setOomolTeamClientForTests, startCatalogOAuth } from "./catalog-connection";
import { CatalogTeamFixture } from "./catalog-team-fixture";

const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#context/container.js");

const service = "github", label = "Support inbox";
const send = "github.send_email", read = "github.list_issues";
const actions = [
  { actionId: send, service, operationType: "write", displayName: "Send email" },
  { actionId: read, service, operationType: "read", description: "Find recent issues" },
];
const message = { actionId: send, input: { to: "buyer@example.test", text: "Order received" } };
/** Always shows a card when nobody set the tool. */
const outside = { actionId: send, input: { to: "customer@outside.example", text: "Order received" } };
const env: NodeJS.ProcessEnv = { NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "fixture", OOMOL_PROJECT_API_KEY: "fixture",
  OOMOL_PROJECT_ID: "fixture", OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test" };

type Person = { userId: string; memberId: string };

/** Eve asks the provider first: a new sign-in throws "authorization required", and a check for a finished one finds none. */
const getToken = async (provider: { getToken(input: unknown): Promise<unknown> }) => provider.getToken({});
const SIGN_IN = { name: "ConnectionAuthorizationRequiredError" };

after(async () => {
  setSessionResolverForTests(undefined);
  await db.$client.end();
});

/** Olivia owns the account. The Slack fixture's member is the teammate, so the same person can be tried in every chat. */
async function setup(t: TestContext) {
  const f = await slackWorkspace(t);
  const { orgId } = f;
  const people: string[] = [];
  const join = async (name: string, role = "member", email?: string): Promise<Person> => {
    const userId = await makeTestUser();
    people.push(userId);
    await db.update(tables.user).set({ name, ...(email ? { email } : {}) }).where(eq(tables.user.id, userId));
    const memberId = randomUUID();
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role });
    return { userId, memberId };
  };
  const mate: Person = { userId: f.userId, memberId: f.memberId };
  const owner = await join("Olivia"), peer = await join("Peer"), admin = await join("Admin", "admin");
  t.after(() => dropTestUsers(people));

  const connect = async (ownerMemberId: string | null, accountLabel: string, connectedByUserId = owner.userId) => {
    const id = randomUUID();
    await db.insert(tables.connection).values({
      id, organizationId: orgId, provider: service, accountLabel, status: "active", connectedByUserId,
      connectedAccountId: `account-${accountLabel}`, remoteProjectId: "fixture", providerConfigId: "config",
      remoteUserId: ownerMemberId ?? orgId, ownerMemberId,
    });
    return id;
  };
  const id = await connect(owner.memberId, label);

  Object.assign(process.env, env);
  const calls: { userId?: string }[] = [];
  /** What the connector service answers: an error for the next actions, and the team's own OAuth apps. */
  const remote: { errorCode?: string; configs: Record<string, unknown>[] } = { configs: [] };
  /** Every email Setall sent. Tests that expect one set up the mail service first. */
  const emails: { to: string[]; subject: string; text: string; html: string }[] = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, options?: RequestInit) => {
    const target = String(url instanceof Request ? url.url : url);
    if (target === "https://api.resend.com/emails") {
      emails.push(JSON.parse(String(options?.body)));
      return Response.json({ id: "email" });
    }
    if (!target.startsWith("https://connector.example.test")) return fetch(url, options);
    if (target.includes("/v1/actions?")) return Response.json({ data: actions.map(({ actionId: id, ...action }) => ({ id, ...action })) });
    if (target.endsWith("/mcp")) {
      const rpc = JSON.parse(String(options?.body));
      const actionId = rpc.params.arguments.actionId;
      const result = actionId ? { action: actions.find((a) => a.actionId === actionId) } : { actions };
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: result } });
    }
    if (target.includes("/provider-configs")) return Response.json({ success: true, data: remote.configs });
    if (typeof options?.body !== "string") throw new TypeError("Not served here: " + target);
    if (remote.errorCode) return Response.json({ success: false, errorCode: remote.errorCode }, { status: 403 });
    calls.push(JSON.parse(options.body));
    return Response.json({ data: { output: { ok: true } } });
  });

  setSessionResolverForTests(async (request) => request.headers.get("x-test-user"));
  const request = async (route: typeof change, who: Person, body?: unknown, target = id) => {
    const headers = { "x-test-user": who.userId };
    const response = await route(new Request("http://localhost", body === undefined ? { headers } : { method: "PATCH", headers, body: JSON.stringify(body) }),
      { params: Promise.resolve({ orgId, service, id: target }) });
    return { status: response.status, body: await response.json() };
  };
  const patch = (who: Person, body: unknown, target = id) => request(change, who, body, target);
  const share = async (...members: Person[]) => {
    const saved = await patch(owner, { accessScope: "shared", sharedMemberIds: members.map((member) => member.memberId) });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    return saved.body;
  };
  const chat = (who: Person) => {
    const current = memberAuth("waka-web", { orgId, memberId: who.memberId, userId: who.userId });
    return { session: { id: randomUUID(), auth: { current, initiator: current } }, callId: randomUUID(),
      abortSignal: AbortSignal.timeout(30_000), getToken } as unknown as ToolContext;
  };
  const tools = connectorTools(process.env)!;
  const run = async (context: unknown, input: Record<string, unknown> = { actionId: read }) => {
    const result = await tools.connector_execute_action.execute(input as never, { callId: randomUUID(), getToken, ...context as object } as unknown as ToolContext) as { ok: boolean };
    assert.equal(result.ok, true, JSON.stringify(result));
    return calls.at(-1);
  };
  const ask = (tool: { approval?: unknown }, toolInput: unknown, context: ToolContext) => {
    const policy = tool.approval as { request(ctx: unknown): Promise<unknown>; prompt(ctx: unknown): string; response(ctx: unknown): Promise<{ status: string }> };
    const callId = randomUUID(), interactionId = randomUUID(), principal = context.session.auth.current!;
    return {
      request: () => policy.request({ ...context, callId, toolInput }),
      prompt: () => policy.prompt({ callId, input: toolInput }),
      respond: (attributes: Record<string, unknown> = {}) => policy.response({
        session: context.session, request: { callId, toolInput, principal, interactionId },
        response: { decision: "approve", principal: { ...principal, attributes: { ...principal.attributes, ...attributes } } },
      }),
      interactionId,
      approved: { ...context, callId, approval: { responder: principal } } as ToolContext,
    };
  };
  const visible = async (who: Person) => (await listConnectionAccounts(orgId, service, who.userId)).map((account) => account.id);
  const grants = () => db.query.connectionMemberAccess.findMany({ where: { connectionId: id } });
  const row = () => db.query.connection.findFirst({ where: { id } }).then(requireRow);
  return { f, orgId, id, owner, mate, peer, admin, join, connect, calls, emails, remote, patch, request, share, chat, tools, run, ask, visible, grants, row };
}

test("an account that stopped working says who can fix it and where", async (t) => {
  const { f, orgId, admin, mate, join, connect, share, chat, tools, remote } = await setup(t);
  Object.assign(process.env, { BETTER_AUTH_URL: "https://waka.test", WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId });
  const page = "https://waka.test/connector/github";
  const nora = await join("Nora");
  const team = await connect(null, "Company", nora.userId);
  const mine = await connect(mate.memberId, "My own", mate.userId);
  const status = (id: string, value: string) => db.update(tables.connection).set({ status: value }).where(eq(tables.connection.id, id));
  const act = async (context: unknown, scope?: string) => {
    const result = await tools.connector_execute_action.execute({ actionId: read, scope } as never,
      { callId: randomUUID(), getToken, ...context as object } as unknown as ToolContext) as { ok: boolean; guidance?: string };
    return result.guidance ?? "";
  };
  const failing = async (context: unknown, scope?: string) => {
    try { return await act(context, scope); } catch (error) { return String(error); }
  };
  const task = (await scheduledToolsContext(f, "web", "personal")).ctx;

  // Someone who does not manage a team account hears who connected it. Whoever does gets the link right away.
  await status(team, "expired");
  assert.match(await failing(chat(mate), "team"), new RegExp(`Tell the person to ask Nora to reconnect it at ${page} and then try again`));
  assert.match(await failing(chat(nora), "team"), /requires authorization/);
  assert.match(await failing(chat(admin), "team"), /requires authorization/);
  await assert.rejects(async () => tools.connector_connect.execute({ service, scope: "team", account: "Company" }, chat(mate)), /ask Nora/);
  // The same answer when the sign-in turns out to be gone in the middle of a call.
  await status(team, "active");
  remote.errorCode = "credential_expired";
  assert.match(await failing(chat(mate), "team"), /sign-in expired.*ask Nora/);
  await status(team, "active");
  assert.match(await failing(chat(nora), "team"), /Retry once to send the user a link/);
  // Nobody is told to ask a person who left.
  await db.delete(tables.member).where(eq(tables.member.id, nora.memberId));
  const left = await failing(chat(mate), "team");
  assert.match(left, /ask Admin to reconnect it/);
  assert.doesNotMatch(left, /Nora/);
  // An external channel names nobody.
  await db.update(tables.connection).set({ status: "active", allowExternalChannels: true }).where(eq(tables.connection.id, team));
  f.room.external = true;
  const partners = await failing(f.makeContext("CPARTNER"), "team");
  assert.match(partners, /Ask a team admin or the member who connected it/);
  assert.doesNotMatch(partners, /Admin to|Nora|\/connector\//);
  f.room.external = false;

  // A scheduled run tells a missing account from an expired one, links to where it is fixed, and never names it.
  await db.delete(tables.connection).where(eq(tables.connection.id, team));
  remote.errorCode = undefined;
  await status(mine, "expired");
  const expired = await failing(task);
  assert.match(expired, new RegExp(`GitHub account's sign-in has expired.*reconnect it: ${page} .*run the task again`));
  assert.doesNotMatch(expired, /My own/);
  assert.match(await failing(task, "team"), new RegExp(`GitHub is not connected.*connect it: ${page} .*run the task again`));

  // A missing permission: the tool to call where the person can sign in at once, and otherwise whom to ask. Whoever reads
  // it also hears what to approve, and what else can be wrong once a new sign-in did not help.
  await status(mine, "active");
  remote.errorCode = "scope_missing";
  await connect(null, "Company", admin.userId);
  const goal = chat(admin);
  Object.assign(goal.session.auth.current!.attributes, { webAudience: "team" });
  const ways: [unknown, string, string][] = [
    [chat(mate), "personal", 'integration_connect now with action reconnect, source oomol, service "github", scope "personal", account "My own" and missingPermission true.*approve every permission there'],
    [chat(admin), "team", 'integration_connect now with action reconnect, source oomol, service "github", scope "team", account "Company" and missingPermission true.*approve every permission there'],
    [chat(mate), "team", `ask Admin to reconnect it and approve that permission at ${page}`],
    [goal, "team", `Tell the person to reconnect it and approve that permission at ${page}`],
    [task, "personal", `Tell the person to reconnect it and approve that permission at ${page}`],
  ];
  const app = { service, authType: "oauth2", oauthConfig: { clientConfigSource: "custom" } };
  const own = { ...app, id: "config", slug: organizationOAuthConfigSlug(orgId, service) };
  const useless = "If it still fails with scope_missing after a new sign-in, do not ask for another one: ";
  const tried: [typeof remote.configs, string][] = [
    // A reconnect would keep the app that lacks the permission.
    [[], `${useless}.*register the team's own OAuth app with it at ${page}, or whoever runs this deployment.*added again as a new one`],
    [[own], `${useless}the team's own OAuth app does not request.* must enable it at ${page}, which signs out every account on that app, and then the account must be reconnected`],
  ];
  for (const [configs, after] of tried) {
    remote.configs = configs;
    for (const [context, scope, way] of ways) assert.match(await act(context, scope), new RegExp(`${way}.*${after}`));
  }
  assert.match(await act(chat(admin), "team"), /This person, a team admin, must enable it/);
  assert.match(await act(chat(mate), "personal"), /Admin must enable it/);

  // The team has its own app, and the account signed in with another one. Only a new account uses the team's.
  remote.configs = [{ ...app, id: "config", slug: "hosted", oauthConfig: { clientConfigSource: "system" } }, { ...own, id: "team-app" }];
  for (const [context, scope, way] of [
    [chat(mate), "personal", 'integration_connect now with action connect, source oomol, service "github", scope "personal" and another true.*with the new account'],
    [chat(mate), "team", `ask Admin to add the account again as a new one at ${page}`],
    [task, "personal", `Tell the person to add the account again as a new one at ${page}`],
  ] as [unknown, string, string][]) {
    const said = await act(context, scope);
    assert.match(said, new RegExp(way + ".*Do not suggest a reconnect.*only a new account uses the team's own OAuth app"));
    assert.doesNotMatch(said, /missingPermission|register|must enable/);
  }

  // A key has no app and nothing to approve.
  remote.configs = [{ id: "config", service, authType: "api_key", slug: "key" }, { ...own, id: "team-app" }];
  for (const [context, scope, way] of [
    [chat(mate), "personal", 'account "My own" and missingPermission true.*enter a key there that has this permission, created at GitHub'],
    [chat(mate), "team", `ask Admin to create a key with that permission at GitHub and reconnect it with that key at ${page}`],
    [task, "personal", `Tell the person to create a key with that permission at GitHub and reconnect it with that key at ${page}`],
  ] as [unknown, string, string][]) {
    const said = await act(context, scope);
    assert.match(said, new RegExp(way));
    assert.doesNotMatch(said, /OAuth app|approve|sign-in/);
  }

  // Only its owner can fix an account that a teammate shares.
  await db.delete(tables.connection).where(eq(tables.connection.id, mine));
  await share(mate);
  remote.configs = [];
  assert.match(await act(chat(mate), "personal"), new RegExp(`Only Olivia.*ask them to reconnect it and approve that permission\\..*${useless}`));
});

test("an account that lacks a permission can be signed in to again without its name", async (t) => {
  const { f, mate, connect, tools } = await setup(t);
  const id = await connect(mate.memberId, "My own", mate.userId);
  const started: string[] = [];
  const context = { ...f.makeContext("CROOM"), callId: randomUUID(), abortSignal: AbortSignal.timeout(30_000),
    getToken: async (_: unknown, options: { authKey: string }) => { started.push(options.authKey); return { token: id }; } } as unknown as ToolContext;
  const reconnect = (fields: object) => tools.connector_connect.execute({ service, scope: "personal", ...fields }, context) as Promise<{ status: string }>;
  assert.equal((await reconnect({ missingPermission: true })).status, "connected");
  assert.equal(started.length, 1);
  assert.ok(started[0]!.startsWith(`connector:github:personal:${id}:`), "it reconnects that account");
});

/** The catalog reads need the service list, which the plain fetch mock above does not serve. */
async function withCatalog(t: TestContext) {
  const fixture = new CatalogTeamFixture();
  setOomolTeamClientForTests(await fixture.start());
  setOomolProjectClientForTests(fixture.projectClient());
  t.after(async () => {
    setOomolTeamClientForTests(undefined);
    setOomolProjectClientForTests(undefined);
    await fixture.close();
  });
  return fixture;
}

test("a refused write respects shared account ownership and keeps names and settings out of external advice", async t => {
  const { f, orgId, mate, share, chat, connect, remote, tools } = await setup(t);
  Object.assign(process.env, { BETTER_AUTH_URL: "https://waka.test", WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId });
  await share(mate);
  remote.errorCode = "policy_denied";
  const run = async (ctx: unknown, scope: string, account: string) => {
    const card = approvalCard(tools.connector_execute_action, { ...outside, scope, account }, ctx);
    await card.approve();
    const result = await card.execute();
    assert.equal(result.error, "policy_denied");
    assert.equal(result.httpStatus, 403);
    return JSON.stringify(result);
  };
  const borrowed = await run(chat(mate), "personal", label);
  assert.match(borrowed, /Only Olivia.*can reconnect/);
  assert.doesNotMatch(borrowed, /integration_connect/);
  const team = await connect(null, "Company");
  await db.update(tables.connection).set({ allowExternalChannels: true }).where(eq(tables.connection.id, team));
  f.room.external = true;
  const external = await run(f.makeContext("CPARTNER"), "team", "Company");
  assert.match(external, /check access/);
  assert.doesNotMatch(external, /Olivia|Company|Admin|connector|integration_connect/);
});

test("a shared account works for the picked teammate in private chats and stays hidden from everyone else", async (t) => {
  const { owner, mate, peer, admin, id, share, visible, chat, run, tools, request, patch, calls } = await setup(t);
  assert.deepEqual(await visible(mate), []);
  assert.deepEqual(await share(mate), { scope: "personal", accessScope: "shared", sharedMemberIds: [mate.memberId] });

  for (const person of [owner, mate]) {
    assert.deepEqual(await visible(person), [id]);
    assert.equal((await run(chat(person)))?.userId, owner.memberId, "actions run on the owner's sign-in");
    assert.equal((await run(chat(person), { actionId: read, account: label, scope: "personal" }))?.userId, owner.memberId);
  }
  const before = calls.length;
  for (const person of [peer, admin]) {
    assert.deepEqual(await visible(person), []);
    await assert.rejects(run(chat(person), { actionId: read, scope: "personal" }), SIGN_IN);
    const found = await tools.connector_search_actions.execute({ q: "issues" }, chat(person)) as { actions: { accounts: unknown[] }[] };
    assert.ok(found.actions.every((action) => action.accounts.length === 0));
    assert.equal((await request(readTools, person)).status, 404);
    assert.equal((await request(disconnect, person)).status, 404);
    for (const body of [{ label: "Mine" }, { scope: "team", expectedScope: "shared" }, { sharedMemberIds: [person.memberId] }, { leaveShared: true }]) {
      assert.equal((await patch(person, body)).status, 404, JSON.stringify(body));
    }
  }
  assert.equal(calls.length, before);
  const found = await tools.connector_search_actions.execute({ q: "issues" }, chat(mate)) as { actions: { accounts: unknown[] }[] };
  assert.deepEqual(found.actions[0]?.accounts, [{ name: label, scope: "personal", status: "active", sharedBy: "Olivia" }]);
});

test("internal Slack rooms require consent for shared accounts, while external rooms and team tasks exclude them", async (t) => {
  const { f, orgId, owner, mate, share, connect, run, tools, calls, ask } = await setup(t);
  await share(mate);
  const rooms = { public: "CROOM", private: "CPRIVATE", group: "GROOM" };
  const teamTask = (await scheduledToolsContext(f, "web", "org")).ctx;
  const search = async (context: unknown) => {
    const found = await tools.connector_search_actions.execute({ q: "issues" }, context as ToolContext);
    assert.ok("actions" in found);
    return found.actions[0].accounts;
  };
  const grant = { scope: "personal", status: "active", sharedBy: "Olivia" };
  f.room.members = ["UBOT", "USENDER"];
  assert.deepEqual(await search(f.makeContext("DDIRECT")), [{ ...grant, name: label }]);
  f.room.members = ["UBOT", "ULISTENER"];
  for (const channel of Object.values(rooms)) {
    const context = f.makeContext(channel);
    assert.deepEqual(await search(context), [grant]);
    await contextStorage.run(new ContextContainer(), async () => {
      const card = ask(tools.connector_execute_action, { actionId: read }, context as unknown as ToolContext);
      assert.equal(await card.request(), "user-approval");
      assert.match(card.prompt(), /shared by Olivia/);
      assert.ok(!card.prompt().includes(label));
      await assert.rejects(run(context), /requires approval/);
      await assert.rejects(run(context, { actionId: read, account: label, scope: "personal" }), /requires approval/);
    });
    await assert.rejects(run(context, { actionId: read, account: label, scope: "team" }), SIGN_IN);
  }
  assert.deepEqual(await search(teamTask), []);
  for (const scope of ["team", "personal", undefined]) {
    await assert.rejects(run(teamTask, { actionId: read, account: label, scope }), /No account is available for this scheduled task/);
  }
  assert.equal(calls.length, 0);
  await connect(null, "Company");
  const team = { name: "Company", scope: "team", status: "active" };
  for (const context of [...Object.values(rooms).map((channel) => f.makeContext(channel)), teamTask]) {
    assert.deepEqual(new Set(await search(context)), new Set(context === teamTask ? [team] : [team, grant]));
    assert.equal((await run(context))?.userId, orgId);
  }
  assert.equal((await chatConnectionAccounts(orgId, null, false, service, true)).length, 0);
  await assert.rejects(db.update(tables.connection).set({ allowExternalChannels: true }).where(eq(tables.connection.ownerMemberId, owner.memberId)));
  // Legacy allowTeamAccountsInChannels=false in DB is ignored: Slack channels still use team and granted accounts.
  await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false }).where(eq(tables.slackConnection.organizationId, orgId));
  assert.deepEqual(new Set(await search(f.makeContext("CROOM"))), new Set([team, grant]));
  assert.deepEqual(await chatConnectionAccounts(orgId, owner.userId, true), []);
});

test("a teammate's personal task checks the share again at each run", async (t) => {
  const { f, owner, mate, share, run, patch, chat, visible, ask, tools, calls } = await setup(t);
  await share(mate);
  const task = (await scheduledToolsContext(f, "web", "personal")).ctx;
  assert.equal((await run(task))?.userId, owner.memberId);
  const pending = ask(tools.connector_execute_action, outside, chat(mate));
  assert.equal(await pending.request(), "user-approval");
  await pending.respond();
  const before = calls.length;

  assert.deepEqual((await patch(owner, { sharedMemberIds: [] })).body, { scope: "personal", accessScope: "personal", sharedMemberIds: [] });
  assert.deepEqual(await visible(mate), []);
  await assert.rejects(run(task), /No account is available for this scheduled task/);
  await assert.rejects(run(chat(mate), { actionId: read, scope: "personal" }), SIGN_IN);
  await assert.rejects(run(pending.approved, outside), /approval is no longer available/);
  assert.equal(calls.length, before);
  await share(mate);
  await run(task);
  assert.equal((await patch(owner, { scope: "personal", expectedScope: "shared" })).status, 200);
  await assert.rejects(run(task), /No account is available/);
});

test("the owner's tool permissions bind the teammate, who cannot change them", async (t) => {
  const { owner, mate, share, run, chat, ask, tools, request, id, calls } = await setup(t);
  await share(mate);
  const mode = (actionId: string, value: "off" | "ask" | "auto") => setConnectionToolPolicy({ connectionId: id, actionId, mode: value, updatedByUserId: owner.userId });
  const context = chat(mate);
  await mode(read, "off");
  await assert.rejects(run(context), /turned off/);
  await mode(read, "ask");
  await assert.rejects(run(context), /requires approval/);
  await mode(read, "auto");
  await run(context);
  await mode(send, "auto");
  await run(context, message);
  await mode(send, "ask");

  // Only the owner is offered to skip later approvals. The card says whose account it is.
  const card = ask(tools.connector_execute_action, message, context);
  assert.equal(await card.request(), "user-approval");
  assert.match(card.prompt(), /Support inbox \(shared by Olivia\)/);
  assert.equal(offeredAlwaysApprove(card.prompt()), null);
  assert.equal((await card.respond({ alwaysApprove: card.interactionId })).status, "rejected");
  assert.ok(offeredAlwaysApprove(await (async () => {
    const own = ask(tools.connector_execute_action, message, chat(owner));
    await own.request();
    return own.prompt();
  })()));

  const view = await request(readTools, mate);
  assert.equal(view.status, 200);
  assert.equal(view.body.canManage, false);
  assert.equal(view.body.tools.find((tool: { actionId: string }) => tool.actionId === send).effectiveMode, "ask");
  for (const body of [{ actionId: send, mode: "auto" }, { resetAll: true }]) assert.equal((await request(saveTools, mate, body)).status, 403);
  assert.equal((await request(readTools, owner)).body.canManage, true);
  assert.equal((await request(saveTools, owner, { actionId: send, mode: "off" })).status, 200);
  const update = ask(tools.connector_update_tool_permissions!, { service, account: label, scope: "personal", changes: [{ actionId: send, mode: "auto" }] }, context);
  assert.match(JSON.stringify(await update.request()), /denied.*Only Olivia/);
  await assert.rejects(run(context, message), /turned off/);
  assert.equal(calls.length, 2);
});

test("a teammate cannot manage a shared account anywhere, but can leave it", async (t) => {
  const { orgId, owner, mate, peer, id, share, patch, request, chat, ask, tools, visible, row, grants, run } = await setup(t);
  await share(mate, peer);
  const before = await row();
  for (const body of [{ label: "Mine" }, { scope: "team", expectedScope: "shared" }, { scope: "personal", expectedScope: "shared" },
    { sharedMemberIds: [] }, { sharedMemberIds: [mate.memberId] }, { allowExternalChannels: true }]) {
    assert.equal((await patch(mate, body)).status, 403, JSON.stringify(body));
  }
  assert.equal((await request(disconnect, mate)).status, 403);
  assert.deepEqual(await startCatalogOAuth({ organizationId: orgId, userId: mate.userId, role: "member" }, service, { connectionId: id }), { ok: false, status: 403, error: "forbidden_role" });
  assert.equal(await chatConnectSummary({ orgId, ...mate, service, scope: "personal", connectionId: id }), null);

  const context = chat(mate);
  const target = { service, account: label, scope: "personal" as const };
  assert.match(JSON.stringify(await ask(tools.connector_disconnect!, target, context).request()), /denied.*Only Olivia/);
  await assert.rejects(async () => tools.connector_disconnect!.execute(target, { ...context, approval: {} } as ToolContext), /Only Olivia/);
  await assert.rejects(async () => tools.connector_connect.execute(target, context), /Only Olivia/);
  // Asking to connect the service starts the teammate's own sign-in instead of reporting Olivia's account as theirs.
  await assert.rejects(async () => tools.connector_connect.execute({ service, scope: "personal" }, context), SIGN_IN);
  await markConnectionExpired({ id, connectedAccountId: before.connectedAccountId! });
  await assert.rejects(run(context), /Only Olivia.*can reconnect/);
  await db.update(tables.connection).set({ status: "active", updatedAt: before.updatedAt }).where(eq(tables.connection.id, id));
  assert.deepEqual(await row(), before);

  assert.equal((await patch(owner, { leaveShared: true })).status, 400);
  assert.equal((await patch(mate, { leaveShared: false })).status, 400);
  assert.deepEqual(await patch(mate, { leaveShared: true }), { status: 200, body: { status: "left" } });
  assert.deepEqual(await visible(mate), []);
  assert.equal((await patch(mate, { leaveShared: true })).status, 404);
  assert.deepEqual((await grants()).map((grant) => grant.memberId), [peer.memberId]);
  assert.deepEqual(await visible(peer), [id]);
});

test("the owner adds teammates to an account from chat, and the card names everyone who can use it", async (t) => {
  const { owner, mate, peer, id, share, chat, tools, visible, grants, row } = await setup(t);
  await withCatalog(t);
  const context = chat(owner);
  const manage = (input: Record<string, unknown>, ctx = context) => approvalCard(tools.connector_manage_account!, { action: "share", service, account: label, language: "en", ...input }, ctx);
  const email = async (who: Person) => (await db.query.user.findFirst({ where: { id: who.userId } }))!.email;
  await share(mate);
  const events = captureProductEvents(t);
  const review = manage({ teammates: ["peer", "Member", (await email(peer)).toUpperCase()] });
  await assert.rejects(review.unapproved, /fresh approval/);
  const text = await review.approve();
  assert.match(text, /^Share this account with teammates\?\n/);
  assert.ok(text.includes("Support inbox") && text.replaceAll("\\", "").includes(await email(peer)), text);
  assert.equal(text.split("\n").filter(line => line.startsWith("•")).length, 1, "only the new person is listed as added");
  assert.ok(/Member/.test(text), "the person who already has access is named too");
  assert.deepEqual(await visible(peer), []);
  const result = await review.execute();
  assert.deepEqual((result.sharedWith as { name: string }[]).map((person) => person.name).sort(), ["Member", "Peer"]);
  assert.deepEqual((await grants()).map((grant) => grant.memberId).sort(), [mate.memberId, peer.memberId].sort());
  assert.deepEqual([await visible(peer), await visible(mate)], [[id], [id]]);
  const { ownerMemberId, allowExternalChannels } = await row();
  assert.deepEqual([ownerMemberId, allowExternalChannels], [owner.memberId, false], "sharing never makes it a team or external account");
  const sent = await events.next();
  assert.deepEqual([sent.event, ownProperties(sent).source, ownProperties(sent).scope, ownProperties(sent).shared_count], ["waka_connection_scope_changed", "agent", "shared", 2]);
  await events.none();
  await assert.rejects(async () => review.execute(), /fresh approval/);
});

test("sharing from chat is refused for anyone but the owner, unclear teammates and changed plans", async (t) => {
  const { f, owner, mate, admin, id, join, connect, share, chat, tools, grants } = await setup(t);
  await withCatalog(t);
  const manage = (input: Record<string, unknown>, ctx: unknown = chat(owner)) => approvalCard(tools.connector_manage_account!, { action: "share", service, account: label, ...input }, ctx);
  await connect(null, "Team account");
  for (let i = 0; i < 2; i++) await join("Sam");
  await join("Slack only", "member", `slack-t1-${randomUUID()}@slack.invalid`);
  await share(mate);
  const before = await grants();
  for (const [input, who, reason] of [
    [{ teammates: ["Peer"] }, mate, /Only Olivia/], [{ teammates: ["Peer"] }, admin, /No accessible/], [{ teammates: ["Peer"], account: "Team account" }, owner, /team account/],
    [{ teammates: ["Nobody"] }, owner, /No other team member/], [{ teammates: ["Olivia"] }, owner, /No other team member/], [{ teammates: ["Slack only"] }, owner, /No other team member/],
    [{ teammates: ["Sam"] }, owner, /Several teammates/], [{ teammates: ["Member"] }, owner, /already shared/], [{}, owner, /Name the teammates/], [{ teammates: [] }, owner, /Invalid/],
    [{ teammates: Array.from({ length: CONNECTION_SHARE_LIMIT + 1 }, (_, i) => `p${i}`) }, owner, /Invalid/], [{ teammates: ["Peer"], scope: "team" }, owner, /Invalid/],
    [{ teammates: ["Peer"], allowExternalChannels: true }, owner, /Invalid/],
  ] as const) assert.match(await manage(input, chat(who)).denial(), reason, JSON.stringify(input));

  const listChanged = manage({ teammates: ["Peer"] });
  await listChanged.approve();
  await share(mate, admin);
  await assert.rejects(async () => listChanged.execute(), /changed in the meantime/);
  await share(mate);
  const reconnected = manage({ teammates: ["Peer"] });
  await reconnected.approve();
  await db.update(tables.connection).set({ connectedAccountId: "another-sign-in" }).where(eq(tables.connection.id, id));
  await assert.rejects(async () => reconnected.execute(), /changed in the meantime/);
  const swapped = manage({ teammates: ["Peer"] });
  await swapped.approve();
  await assert.rejects(async () => swapped.execute({ action: "share", service, account: label, teammates: ["Admin"] }), /changed in the meantime/);
  assert.deepEqual((await grants()).map((grant) => grant.memberId), before.map((grant) => grant.memberId));

  // One full list: the limit counts the people who already have access.
  const crowd = await Promise.all(Array.from({ length: CONNECTION_SHARE_LIMIT }, (_, index) => join(`Crowd ${index}`)));
  await share(...crowd);
  assert.match(await manage({ teammates: ["Peer"] }).denial(), new RegExp(`at most ${CONNECTION_SHARE_LIMIT}`));

  for (const flag of ["external", "guest", "unavailable"] as const) {
    f.room[flag] = true;
    assert.ok(await manage({ teammates: ["Peer"] }, f.makeContext("CROOM")).denial(), flag);
    f.room[flag] = false;
  }
  assert.match(await manage({ teammates: ["Peer"] }, f.makeContext("CROOM")).denial(), /direct chat/);
  assert.match(await manage({ teammates: ["Peer"] }, (await scheduledToolsContext(f, "web", "personal")).ctx).denial(), /interactive internal chat/);
});

test("account changes that the Integrations page saves at once run when asked for, and the rest shows a card", async (t) => {
  const { f, owner, mate, admin, peer, share, tools, connect, grants, row } = await setup(t);
  await withCatalog(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const team = await connect(null, "Team account", admin.userId);
  const { say, model, states } = scriptedDecisions(t, owner.userId);
  for (const who of [mate, admin]) say("Change this account", who.userId);
  say("Share my Support inbox with Peer");
  await contextStorage.run(new ContextContainer(), async () => {
    const manage = (input: Record<string, unknown>, who = owner) => approvalCard(tools.connector_manage_account!, { service, account: label, language: "en", ...input }, {
      session: { id: randomUUID(), turn: { id: "turn", sequence: 0 }, auth: { current: memberAuth("waka-web", { ...who, orgId: f.orgId }) } }, abortSignal: AbortSignal.timeout(60_000),
    });
    const toPeer = { action: "share", teammates: ["Peer"] };
    const run = async (input: Record<string, unknown>, who = owner) => {
      const change = manage(input, who);
      await assert.rejects(change.unapproved, /fresh approval/, "nothing runs before it was reviewed");
      assert.equal(await change.request(), "approved", JSON.stringify(input));
      const result = await change.unapproved();
      await assert.rejects(change.unapproved, /fresh approval/, "a decision is used once");
      return result;
    };
    await run(toPeer);
    assert.match(states[0]!, /Action: share_account\n[^]*Support inbox[^]*Peer/);
    assert.deepEqual((await grants()).map((grant) => grant.memberId), [peer.memberId]);
    await run({ action: "remove_teammate", teammates: ["Peer"] });
    assert.deepEqual(await grants(), []);
    await run({ action: "rename", account: undefined, renames: [{ account: label, scope: "personal", newName: "Help desk" }] });
    assert.equal((await row()).accountLabel, "Help desk");
    await db.update(tables.connection).set({ allowExternalChannels: true }).where(eq(tables.connection.id, team));
    await run({ action: "close_external_access", account: "Team account" }, admin);
    await run({ action: "make_personal", account: "Team account" }, admin);
    assert.equal((await db.query.connection.findFirst({ where: { id: team } }))!.ownerMemberId, admin.memberId);
    await connect(null, "Shop account", admin.userId);

    const asked = states.length;
    await share(mate);
    for (const [input, who] of [
      [{ action: "share_team", account: "Help desk" }, owner], [{ action: "open_external_access", account: "Shop account" }, admin], [{ action: "leave_shared", account: "Help desk" }, mate],
    ] as const) {
      const change = manage(input, who);
      assert.equal(await change.request(), "user-approval", input.action);
      await assert.rejects(change.unapproved, /fresh approval/);
    }
    assert.equal(states.length, asked, "code decides these without the model");
    model.asked = 0.3;
    assert.equal(await manage({ ...toPeer, account: "Help desk" }).request(), "user-approval");
  });
});

test("a teammate leaves a shared account from chat, and nobody else loses it", async (t) => {
  const { owner, mate, peer, id, share, chat, tools, visible, connect } = await setup(t);
  await withCatalog(t);
  await share(mate, peer);
  await connect(null, "Team account");
  const manage = (who: Person, input: Record<string, unknown> = {}) => approvalCard(tools.connector_manage_account!, { action: "leave_shared", service, account: label, language: "en", ...input }, chat(who));
  assert.match(await manage(owner).denial(), /integration_connect with action disconnect/);
  assert.match(await manage(mate, { account: "Team account" }).denial(), /team account/);
  const stale = manage(mate);
  await stale.approve();
  await db.update(tables.connection).set({ accountLabel: "Renamed" }).where(eq(tables.connection.id, id));
  await assert.rejects(async () => stale.execute(), /No accessible/);
  await db.update(tables.connection).set({ accountLabel: label }).where(eq(tables.connection.id, id));
  const review = manage(mate);
  const text = await review.approve();
  assert.match(text, /^Remove this shared account from your list\?\n/);
  assert.ok(text.includes(label) && text.includes("Olivia"), text);
  assert.ok((await visible(mate)).includes(id));
  assert.equal((await review.execute()).removedFromList, true);
  assert.deepEqual(await Promise.all([mate, peer, owner].map(async (who) => (await visible(who)).includes(id))), [false, true, true]);

  for (const [who, input] of [[peer, {}], [owner, { action: "share", teammates: ["Member"] }]] as const) {
    const headings = new Set<string>();
    for (const language of LOCALES) {
      const card = manage(who, { ...input, language });
      assert.equal(await card.request(), "user-approval");
      assert.equal(inferApprovalLocale(card.prompt(), language === "en" ? "zh" : "en"), language);
      headings.add(card.prompt().split("\n")[0]!);
    }
    assert.equal(headings.size, LOCALES.length);
  }
});

test("an admin changes external access to a team account from chat", async (t) => {
  const { f, mate, admin, chat, tools, connect } = await setup(t);
  await withCatalog(t);
  const team = await connect(null, "Team account", mate.userId);
  await connect(null, "Closed account");
  const setOpen = (id: string) => db.update(tables.connection).set({ allowExternalChannels: true }).where(eq(tables.connection.id, id));
  const open = async () => (await db.query.connection.findFirst({ where: { id: team } }))!.allowExternalChannels;
  await setOpen(team);
  const manage = (who: Person | ToolContext, input: Record<string, unknown> = {}) => approvalCard(tools.connector_manage_account!,
    { action: "close_external_access", service, account: "Team account", language: "en", ...input }, "userId" in who ? chat(who) : who);

  // The member who connected the account manages the rest of it, but external access is for admins, as on its page.
  assert.match(await manage(mate).denial(), /Only a team admin/);
  assert.match(await manage(admin, { account: label }).denial(), /No github team account/, "a personal account, even someone else's, reads as unknown");
  assert.match(await manage(admin, { account: "Closed account" }).denial(), /already closed/);
  assert.match(await manage(admin, { account: undefined }).denial(), /exact account name/);

  const denied = manage(admin);
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(async () => denied.execute(), /fresh approval/);
  const stale = manage(admin);
  await stale.approve();
  await db.update(tables.connection).set({ connectedAccountId: "another-grant" }).where(eq(tables.connection.id, team));
  await assert.rejects(async () => stale.execute(), /changed in the meantime/);
  assert.equal(await open(), true);

  const events = captureProductEvents(t);
  const review = manage(admin);
  assert.match(await review.approve(), /^Close this team account to external channels\?\n.+ · Team account\nAllow in external channels · On → Off$/);
  assert.equal(await open(), true, "nothing changes before approval");
  const done = await review.execute();
  assert.deepEqual([done.ok, done.account, done.allowExternalChannels], [true, "Team account", false]);
  assert.equal(await open(), false);
  const { source, external_access } = ownProperties(await events.next());
  assert.deepEqual([source, external_access], ["agent", false]);

  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const reopen = manage(admin, { action: "open_external_access" });
  assert.match(await reopen.approve(), /Off → On.*\nPeople outside/);
  await reopen.execute();
  assert.equal(await open(), true);
  // An admin can do it in an internal channel too. An external one gets nothing.
  await setOpen(team);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const room = f.makeContext("CROOM") as unknown as ToolContext;
  const headings = new Set<string>();
  for (const language of LOCALES) {
    const card = manage(room, { language });
    assert.equal(await card.request(), "user-approval");
    assert.equal(inferApprovalLocale(card.prompt(), language === "en" ? "zh" : "en"), language);
    assert.ok(card.prompt().includes(DICTIONARY[language].connectorExternalChannelsLabel), card.prompt());
    headings.add(card.prompt().split("\n")[0]!);
  }
  assert.equal(headings.size, LOCALES.length);
  f.room.external = true;
  assert.match(await manage(f.makeContext("CROOM") as unknown as ToolContext).denial(), /./);
  assert.equal(await open(), true);
});

/** The changes that only an account's managers can save. Rename last: it is the one that would stick. */
const MANAGED = (memberIds: string[]) => [
  { scope: "personal", expectedScope: "team" }, { sharedMemberIds: memberIds }, { sharedMemberIds: [] }, { label: "Taken" },
];

test("a member who gives the team their own account keeps managing it in the console", async (t) => {
  const { orgId, owner, mate, peer, admin, id, share, connect, patch, request, grants, visible, row } = await setup(t);
  await share(mate);
  const before = await row();
  assert.equal((await patch(owner, { scope: "team", expectedScope: "personal" })).status, 409, "the page showed older access");
  assert.equal((await patch(owner, { scope: "team" })).status, 400);
  await db.update(tables.connection).set({ status: "pending" }).where(eq(tables.connection.id, id));
  assert.equal((await patch(owner, { scope: "team", expectedScope: "shared" })).status, 409, "a reconnect is in progress");
  assert.equal((await patch(owner, { sharedMemberIds: [] })).status, 200, "access can be revoked during a reconnect");
  await share(mate);
  await db.update(tables.connection).set({ status: "active" }).where(eq(tables.connection.id, id));
  await setConnectionToolPolicy({ connectionId: id, actionId: send, mode: "off", updatedByUserId: owner.userId });

  const toTeam = async (expectedScope: string) => assert.deepEqual(await patch(owner, { scope: "team", expectedScope }), { status: 200, body: { scope: "team", accessScope: "team" } });
  await toTeam("shared");
  assert.deepEqual(await grants(), []);
  const promoted = await row();
  assert.equal(promoted.ownerMemberId, null);
  assert.equal(promoted.remoteUserId, before.remoteUserId, "the sign-in stays the same");
  assert.equal(promoted.connectedByUserId, owner.userId);
  for (const person of [owner, mate, peer, admin]) assert.deepEqual(await visible(person), [id]);
  assert.equal((await listConnectionAccounts(orgId)).length, 1);
  const mode = async (who: Person) => (await request(readTools, who)).body.tools.find((tool: { actionId: string }) => tool.actionId === send).effectiveMode;
  assert.equal(await mode(mate), "off", "tool permissions carry over to the team");

  // Another member can use it but not manage it. The member who connected it manages it like an admin.
  for (const body of MANAGED([peer.memberId])) assert.equal((await patch(mate, body)).status, 403, JSON.stringify(body));
  assert.equal((await request(disconnect, mate)).status, 403);
  assert.equal((await request(saveTools, mate, { actionId: send, mode: "auto" })).status, 403);
  assert.equal((await request(readTools, mate)).body.canManage, false);
  assert.deepEqual(await row(), promoted);
  for (const person of [owner, admin]) {
    assert.equal((await request(readTools, person)).body.canManage, true);
    assert.equal((await request(saveTools, person, { actionId: read, mode: person === owner ? "ask" : null })).status, 200);
    assert.deepEqual(await patch(person, { label: `Renamed ${person.memberId.slice(0, 8)}` }), { status: 200, body: { label: `Renamed ${person.memberId.slice(0, 8)}` } });
  }

  // External Slack channels stay an admin setting. Taking the account back ends that use.
  const allowed = async () => (await row()).allowExternalChannels;
  for (const person of [owner, mate]) assert.equal((await patch(person, { allowExternalChannels: true })).status, 403);
  assert.equal(await allowed(), false);
  assert.equal((await patch(admin, { allowExternalChannels: true })).status, 200);
  assert.equal((await patch(owner, { allowExternalChannels: false })).status, 403);
  assert.equal(await allowed(), true);
  await db.update(tables.connection).set({ status: "pending" }).where(eq(tables.connection.id, id));
  assert.equal((await patch(owner, { sharedMemberIds: [mate.memberId] })).status, 409, "a reconnect keeps its owner");
  assert.deepEqual([(await row()).ownerMemberId, await allowed(), await grants()], [null, true, []]);
  await db.update(tables.connection).set({ status: "active" }).where(eq(tables.connection.id, id));
  assert.equal((await patch(owner, { sharedMemberIds: [randomUUID()] })).status, 400);
  assert.deepEqual([(await row()).ownerMemberId, await allowed()], [null, true], "a rejected list changes nothing");
  assert.deepEqual(await patch(owner, { accessScope: "shared", sharedMemberIds: [owner.memberId, mate.memberId] }),
    { status: 200, body: { scope: "personal", accessScope: "shared", sharedMemberIds: [mate.memberId] } });
  assert.deepEqual([(await row()).ownerMemberId, await allowed()], [owner.memberId, false]);
  assert.deepEqual((await grants()).map((grant) => [grant.memberId, grant.grantedByUserId]), [[mate.memberId, owner.userId]]);
  for (const person of [peer, admin]) assert.deepEqual(await visible(person), []);
  assert.equal(await mode(mate), "off");

  await toTeam("shared");
  assert.equal((await patch(admin, { allowExternalChannels: true })).status, 200);
  assert.deepEqual(await patch(owner, { scope: "personal", expectedScope: "team" }), { status: 200, body: { scope: "personal", accessScope: "personal" } });
  assert.deepEqual([(await row()).ownerMemberId, await allowed()], [owner.memberId, false]);
  assert.deepEqual(await visible(admin), []);
  assert.equal((await patch(admin, { label: "Mine" })).status, 404);

  // A private account can go to the team directly too, and be disconnected from there.
  const second = await connect(owner.memberId, "Second");
  assert.equal((await patch(owner, { scope: "team", expectedScope: "personal" }, second)).status, 200);
  assert.deepEqual(await visible(mate), [second]);
  await withCatalog(t);
  const remove = (who: Person) => request(disconnect, who, undefined, second);
  assert.equal((await remove(mate)).status, 403);
  assert.deepEqual(await remove(owner), { status: 200, body: { status: "disconnected" } });
  assert.deepEqual(await visible(owner), [id]);
});

test("an admin can take back a team account a member connected, for themself or chosen teammates", async (t) => {
  const { owner, mate, admin, id, patch, grants, visible, row } = await setup(t);
  assert.equal((await patch(owner, { scope: "team", expectedScope: "personal" })).status, 200);
  assert.equal((await patch(admin, { scope: "personal", expectedScope: "team" })).status, 200);
  assert.equal((await row()).ownerMemberId, admin.memberId);
  for (const person of [owner, mate]) assert.deepEqual(await visible(person), []);
  // It is the admin's own account now: having connected it once gives no access to a private account.
  for (const body of [...MANAGED([mate.memberId]), { scope: "team", expectedScope: "personal" }]) assert.equal((await patch(owner, body)).status, 404, JSON.stringify(body));

  assert.equal((await patch(admin, { scope: "team", expectedScope: "personal" })).status, 200);
  assert.equal((await patch(admin, { sharedMemberIds: [mate.memberId] })).status, 200);
  assert.equal((await row()).ownerMemberId, admin.memberId);
  assert.deepEqual((await grants()).map((grant) => grant.memberId), [mate.memberId]);
  assert.deepEqual([await visible(owner), await visible(mate), await visible(admin)], [[], [id], [id]]);
});

test("an admin who reconnects a member's team account takes over its management", async (t) => {
  const { orgId, owner, mate, admin, id, patch, request, row } = await setup(t);
  const fixture = await withCatalog(t);
  const reconnect = (who: Person, role: string) => startCatalogOAuth({ organizationId: orgId, userId: who.userId, role }, service, { connectionId: id });
  assert.equal((await patch(owner, { scope: "team", expectedScope: "personal" })).status, 200);
  // Edits by an admin are not a reconnect.
  assert.equal((await patch(admin, { label: "Renamed" })).status, 200);
  assert.equal((await request(saveTools, admin, { actionId: read, mode: "auto" })).status, 200);
  assert.equal((await patch(admin, { allowExternalChannels: true })).status, 200);
  assert.equal((await row()).connectedByUserId, owner.userId);

  await db.update(tables.connection).set({ status: "expired", connectedAccountId: null, providerConfigId: null, remoteProjectId: null }).where(eq(tables.connection.id, id));
  const refused = async () => {
    for (const body of [...MANAGED([mate.memberId]), { sharedMemberIds: [owner.memberId] }]) assert.equal((await patch(owner, body)).status, 403, JSON.stringify(body));
    assert.equal((await request(saveTools, owner, { actionId: send, mode: "auto" })).status, 403);
    assert.equal((await request(disconnect, owner)).status, 403);
    assert.deepEqual(await reconnect(owner, "member"), { ok: false, status: 403, error: "forbidden_role" });
  };
  const started = await reconnect(admin, "admin");
  assert.ok(started.ok);
  await refused();
  fixture.markConnected(started.connectionRequestId, "app_admin");
  // Any page load settles the sign-in, whoever opens it.
  await listServiceAccounts({ organizationId: orgId, userId: mate.userId, role: "member" }, service);
  await listServiceAccounts({ organizationId: orgId, userId: admin.userId, role: "admin" }, service);
  const reconnected = await row();
  assert.deepEqual([reconnected.status, reconnected.connectedAccountId, reconnected.ownerMemberId, reconnected.connectedByUserId], ["active", "app_admin", null, admin.userId]);
  await refused();
  assert.equal((await request(readTools, owner)).body.canManage, false);
  assert.deepEqual(await row(), reconnected);

  assert.equal((await request(readTools, admin)).body.canManage, true);
  assert.equal((await request(saveTools, admin, { actionId: send, mode: "ask" })).status, 200);
  assert.equal((await patch(admin, { label: "Admin's" })).status, 200);
  // The same holds for an account the admin took back, reconnected as their own and gave to the team again.
  assert.equal((await patch(admin, { scope: "personal", expectedScope: "team" })).status, 200);
  await db.update(tables.connection).set({ connectedByUserId: owner.userId }).where(eq(tables.connection.id, id));
  const again = await reconnect(admin, "admin");
  assert.ok(again.ok);
  fixture.markConnected(again.connectionRequestId, "app_admin_2");
  await listServiceAccounts({ organizationId: orgId, userId: admin.userId, role: "admin" }, service);
  assert.equal((await patch(admin, { scope: "team", expectedScope: "personal" })).status, 200);
  await refused();
  assert.equal((await request(disconnect, admin)).status, 200);
});

test("the member who connected a team account manages it from chat, and other members cannot", async (t) => {
  const { f, orgId, owner, mate, admin, id, patch, connect, chat, ask, tools, run, row } = await setup(t);
  assert.equal((await patch(owner, { scope: "team", expectedScope: "personal" })).status, 200);
  const target = { service, account: label, scope: "team" as const };
  const managersOnly = /Only a team admin or the member who connected it can/;

  // Tool permissions, and the offer to skip later approvals.
  const change = (mode: string) => ({ ...target, changes: [{ actionId: read, mode }] });
  const update = tools.connector_update_tool_permissions!;
  assert.match(JSON.stringify(await ask(update, change("ask"), chat(mate)).request()), managersOnly);
  const saved = ask(update, change("ask"), chat(owner));
  assert.equal(await saved.request(), "user-approval");
  await saved.respond();
  await update.execute(change("ask") as never, saved.approved);
  await assert.rejects(run(chat(mate)), /requires approval/);
  for (const [who, manages] of [[owner, true], [admin, true], [mate, false]] as const) {
    const listed = await tools.connector_list_tool_permissions!.execute(target, chat(who)) as { canManage: boolean };
    assert.equal(listed.canManage, manages);
    const card = ask(tools.connector_execute_action, outside, chat(who));
    assert.equal(await card.request(), "user-approval");
    assert.equal(offeredAlwaysApprove(card.prompt()) !== null, manages);
    if (!manages) assert.equal((await card.respond({ alwaysApprove: card.interactionId })).status, "rejected");
  }
  const always = ask(tools.connector_execute_action, outside, chat(owner));
  await always.request();
  assert.equal((await always.respond({ alwaysApprove: always.interactionId })).status, "allowed");
  assert.equal((await run(chat(mate), message))?.userId, owner.memberId, "now automatic for the whole team");

  // Reconnect: only a manager gets a sign-in link.
  const { connectedAccountId } = await row();
  await markConnectionExpired({ id, connectedAccountId: connectedAccountId! });
  for (const call of [() => tools.connector_connect.execute(target, chat(mate)), () => run(chat(mate), { actionId: send, input: message.input })]) {
    await assert.rejects(async () => call(), managersOnly);
  }
  for (const who of [owner, admin]) await assert.rejects(async () => tools.connector_connect.execute(target, chat(who)), SIGN_IN);
  await assert.rejects(async () => tools.connector_connect.execute({ service, scope: "team", another: true }, chat(mate)), SIGN_IN, "any member can add one");
  const actor = (who: Person) => ({ organizationId: orgId, userId: who.userId, role: "member" });
  assert.equal((await chatConnectSummary({ orgId, ...owner, service, scope: "team", connectionId: id }))?.account?.connectedByRequester, true);
  assert.equal((await chatConnectSummary({ orgId, ...mate, service, scope: "team", connectionId: id }))?.account?.connectedByRequester, false);
  await withCatalog(t);
  await db.update(tables.connection).set({ providerConfigId: null, remoteProjectId: null }).where(eq(tables.connection.id, id));
  assert.deepEqual(await startCatalogOAuth(actor(mate), service, { connectionId: id }), { ok: false, status: 403, error: "forbidden_role" });
  assert.equal((await startCatalogOAuth(actor(owner), service, { connectionId: id, scope: "team" })).ok, true);
  const reconnecting = await row();
  assert.deepEqual([reconnecting.status, reconnecting.ownerMemberId, reconnecting.connectedByUserId], ["pending", null, owner.userId]);

  // Disconnect, from a direct chat and from a room, where only team accounts are listed.
  await db.update(tables.connection).set({ status: "active", connectedAccountId, providerConfigId: "config", remoteProjectId: "fixture" }).where(eq(tables.connection.id, id));
  const disconnectTool = tools.connector_disconnect!;
  assert.match(JSON.stringify(await ask(disconnectTool, target, chat(mate)).request()), managersOnly);
  await assert.rejects(async () => disconnectTool.execute(target, { ...chat(mate), approval: {} } as ToolContext), managersOnly);
  const room = await connect(null, "Room", mate.userId);
  for (const [context, input] of [[chat(owner), target], [f.makeContext("CROOM") as unknown as ToolContext, { ...target, account: "Room" }]] as const) {
    const pending = ask(disconnectTool, input, context);
    assert.equal(await pending.request(), "user-approval");
    await pending.respond();
    assert.equal((await disconnectTool.execute(input, pending.approved) as { status: string }).status, "disconnected");
  }
  assert.equal(await db.$count(tables.connection, inArray(tables.connection.id, [id, room])), 0);
});

test("the share list accepts only current console members of the same team and is replaced as a whole", async (t) => {
  const { owner, mate, peer, orgId, join, share, patch, grants } = await setup(t);
  const otherOrg = await makeTestOrg(), outsider = await makeTestUser();
  t.after(async () => { await dropTestOrgs([otherOrg]); await dropTestUsers([outsider]); });
  await makeTestMember(otherOrg, outsider);
  const stranger = await db.query.member.findFirst({ where: { organizationId: otherOrg, userId: outsider } }).then(requireRow);
  const slackOnly = await join("Slack only", "member", `slack-t1-${randomUUID()}@slack.invalid`);
  const teamsOnly = await join("Teams only", "member", `${randomUUID()}@teams.invalid`);
  await share(mate);
  const [first] = await grants();
  assert.equal(first?.grantedByUserId, owner.userId);
  const ids = (...people: { memberId: string }[]) => people.map((person) => person.memberId);
  for (const sharedMemberIds of [[...ids(peer), stranger.id], ids(slackOnly), ids(teamsOnly), [randomUUID()], [outsider], "all", [1], [""],
    Array.from({ length: CONNECTION_SHARE_LIMIT + 1 }, () => randomUUID())]) {
    assert.equal((await patch(owner, { sharedMemberIds })).status, 400, JSON.stringify(sharedMemberIds));
  }
  for (const body of [{ accessScope: "team", sharedMemberIds: ids(peer) }, { accessScope: "shared" },
    { sharedMemberIds: ids(peer), label: "Two changes" }, { sharedMemberIds: ids(peer), scope: "personal", expectedScope: "shared" }]) {
    assert.equal((await patch(owner, body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await grants(), [first], "a rejected list changes nothing");

  assert.deepEqual((await share(owner, mate, mate, peer)).sharedMemberIds, ids(mate, peer), "the owner and repeats are left out");
  assert.deepEqual((await grants()).find((grant) => grant.memberId === mate.memberId), first, "a teammate who stays keeps their row");
  await share(peer);
  assert.deepEqual((await grants()).map((grant) => grant.memberId), ids(peer));
  assert.equal((await share(owner)).accessScope, "personal");
  assert.deepEqual(await grants(), []);
  // The composite foreign key refuses a row that names another team.
  await assert.rejects(db.insert(tables.connectionMemberAccess).values({ connectionId: (await db.query.connection.findFirst({ where: { organizationId: orgId } }))!.id, organizationId: otherOrg, memberId: stranger.id }));
});

test("two teammates can share accounts with each other at the same time", async (t) => {
  const { id, owner, mate, share, connect, patch, grants, visible } = await setup(t);
  const other = await connect(mate.memberId, "Mate's");
  for (let round = 0; round < 5; round += 1) {
    const saved = await Promise.all([share(mate), patch(mate, { sharedMemberIds: [owner.memberId] }, other)]);
    assert.equal(saved[1].status, 200);
    const cleared = await Promise.all([patch(owner, { sharedMemberIds: [] }), patch(mate, { sharedMemberIds: [] }, other)]);
    assert.deepEqual(cleared.map(({ status }) => status), [200, 200]);
  }
  await Promise.all([share(mate), patch(mate, { sharedMemberIds: [owner.memberId] }, other)]);
  assert.equal((await grants()).length, 1);
  for (const person of [owner, mate]) assert.deepEqual((await visible(person)).sort(), [id, other].sort());
});

test("leaving the team removes a teammate's access, and the owner's account goes with the owner", async (t) => {
  const { orgId, owner, mate, peer, id, share, grants, visible, row } = await setup(t);
  await share(mate, peer);
  await db.delete(tables.member).where(eq(tables.member.id, peer.memberId));
  assert.deepEqual((await grants()).map((grant) => grant.memberId), [mate.memberId]);
  await db.delete(tables.member).where(eq(tables.member.id, mate.memberId));
  assert.deepEqual(await grants(), []);
  assert.deepEqual((await listConnectionAccounts(orgId, service, owner.userId)).map((account) => account.accessScope), ["personal"]);
  assert.equal((await row()).status, "active");
  // Rejoining does not bring the access back.
  await makeTestMember(orgId, mate.userId);
  assert.deepEqual(await visible(mate), []);
  const rejoined = await db.query.member.findFirst({ where: { organizationId: orgId, userId: mate.userId } }).then(requireRow);
  await share({ userId: mate.userId, memberId: rejoined.id });
  await db.delete(tables.member).where(eq(tables.member.id, owner.memberId));
  assert.equal(await db.$count(tables.connection, eq(tables.connection.id, id)), 0);
  assert.deepEqual(await grants(), []);
});

test("the account list says whether this deployment can watch the app for events", async (t) => {
  const { orgId, owner } = await setup(t);
  await withCatalog(t);
  // The Slack fixture gave this test its own process.env.
  Object.assign(process.env, env);
  for (const [secret, expected] of [["whsec_test", true], [" ", false], ["", false]] as const) {
    process.env.OOMOL_WEBHOOK_SECRET = secret;
    const body = await listServiceAccounts({ organizationId: orgId, userId: owner.userId, role: "member" }, service);
    assert.ok(!("ok" in body));
    assert.equal(body.appEventsAvailable, expected);
  }
});

test("each person's account list says who shares what, without naming other teammates", async (t) => {
  const { orgId, owner, mate, peer, admin, share, connect } = await setup(t);
  await withCatalog(t);
  await share(mate, peer);
  await connect(null, "Company");
  const list = async (who: Person, role = "member") => {
    const body = await listServiceAccounts({ organizationId: orgId, userId: who.userId, role }, service);
    assert.ok(!("ok" in body));
    return new Map(body.accounts.map((account) => [account.label, account]));
  };
  const own = (await list(owner)).get(label)!;
  assert.deepEqual([own.scope, own.accessScope, own.isOwner, own.canManage, own.canShareToTeam, own.sharedBy], ["personal", "shared", true, true, true, null]);
  assert.deepEqual(own.sharedWith.map((person) => person.memberId).sort(), [mate.memberId, peer.memberId].sort());
  assert.equal(own.sharedWith.find((person) => person.memberId === mate.memberId)?.userId, mate.userId);
  const seen = (await list(mate)).get(label)!;
  assert.deepEqual([seen.scope, seen.accessScope, seen.isOwner, seen.canManage, seen.canShareToTeam, seen.sharedWith], ["personal", "shared", false, false, false, []]);
  assert.equal(seen.sharedBy?.memberId, owner.memberId);
  assert.equal(seen.sharedBy?.name, "Olivia");
  assert.doesNotMatch(JSON.stringify(seen), new RegExp(`${peer.memberId}|${peer.userId}`));
  assert.deepEqual([...(await list(admin, "admin")).keys()], ["Company"]);
  // Olivia connected the team account too: she and the admin manage it, the others only use it.
  for (const [who, role, manages] of [[admin, "admin", true], [owner, "member", true], [mate, "member", false], [peer, "member", false]] as const) {
    const company = (await list(who, role)).get("Company")!;
    assert.deepEqual([company.accessScope, company.isOwner, company.canManage, company.canShareToTeam, company.sharedWith], ["team", false, manages, false, []]);
  }

  const counts = async (who: Person) => {
    const body = await listConnectorCatalog({ organizationId: orgId, userId: who.userId, role: "member" });
    assert.ok(!("ok" in body));
    const { active, team, shared, personal } = body.services.find((item) => item.service === service)!.accounts;
    return [active, team.active, shared.active, personal.active];
  };
  assert.deepEqual(await counts(owner), [2, 1, 1, 0]);
  assert.deepEqual(await counts(mate), [2, 1, 1, 0]);
  assert.deepEqual(await counts(admin), [1, 1, 0, 0]);

  const summary = await activeConnectedSummary({ orgId, userId: mate.userId, includeMcp: false, env: process.env });
  assert.match(formatConnectedSummaryForPrompt(summary) ?? "", /1 team, 1 personal/);
  const room = await activeConnectedSummary({ orgId, userId: null, includeMcp: false, env: process.env });
  assert.deepEqual(room.accounts.map((account) => account.label), ["Company"]);
});

test("access changes send one event each with only categories and counts", async (t) => {
  const { owner, mate, peer, share, patch } = await setup(t);
  const events = captureProductEvents(t);
  const next = async () => {
    const event = await events.next();
    assert.equal(event.event, "waka_connection_scope_changed");
    assert.doesNotMatch(JSON.stringify(event), new RegExp(`Support inbox|Olivia|${mate.memberId}`));
    const { kind, scope, previous_scope, shared_count, left } = ownProperties(event);
    return [kind, scope, previous_scope, shared_count, left];
  };
  await share(mate, peer);
  assert.deepEqual(await next(), ["catalog", "shared", "personal", 2, undefined]);
  await share(mate, peer);
  await patch(owner, { sharedMemberIds: [randomUUID()] });
  await patch(owner, { scope: "personal", expectedScope: "personal" });
  await events.none();
  await patch(mate, { leaveShared: true });
  assert.deepEqual(await next(), ["catalog", "shared", "shared", 1, true]);
  await patch(owner, { scope: "team", expectedScope: "shared" });
  assert.deepEqual(await next(), ["catalog", "team", "shared", 0, undefined]);
  await patch(owner, { scope: "team", expectedScope: "team" });
  await patch(mate, { sharedMemberIds: [peer.memberId] });
  await events.none();
  await patch(owner, { sharedMemberIds: [mate.memberId] });
  assert.deepEqual(await next(), ["catalog", "shared", "team", 1, undefined]);
  await patch(owner, { scope: "team", expectedScope: "shared" });
  assert.deepEqual(await next(), ["catalog", "team", "shared", 0, undefined]);
  await patch(owner, { scope: "personal", expectedScope: "team" });
  assert.deepEqual(await next(), ["catalog", "personal", "team", 0, undefined]);
});

test("account ownership and revocation recheck direct chat, manager and unchanged grants", async t => {
  const { f, owner, mate, peer, share, grants, chat, tools, row } = await setup(t);
  await withCatalog(t);
  const card = (action: string, ctx: unknown = chat(owner)) => approvalCard(tools.connector_manage_account!,
    { action, service, account: label, language: "en", ...(action === "remove_teammate" && { teammates: ["Peer"] }) }, ctx);
  await share(peer, mate);
  assert.match(await card("share_team", chat(peer)).denial(), /manager/);
  assert.match(await card("share_team", f.makeContext("CROOM")).denial(), /direct chat/);
  const ambiguous = approvalCard(tools.connector_manage_account!, { action: "share_team", service, account: label, teammates: ["Peer"] }, chat(owner));
  assert.match(await ambiguous.denial(), /named teammates/);
  const stale = card("share_team");
  await stale.approve();
  const remove = card("remove_teammate");
  assert.match(await remove.approve(), /^Change who can use this account\?\n[^]*On → Off/);
  await remove.execute();
  assert.deepEqual((await grants()).map(g => g.memberId), [mate.memberId]);
  await assert.rejects(stale.execute(), /fresh approval/);
  assert.match(await card("remove_teammate").denial(), /already/);
  const publish = card("share_team");
  assert.match(await publish.approve(), /^Change who can use this account\?\n[^]*All team members/);
  await publish.execute();
  assert.equal((await row()).ownerMemberId, null);
  assert.match(await card("share_team").denial(), /already/);
  assert.match(await card("make_personal", chat(peer)).denial(), /manager/);
  const take = card("make_personal");
  assert.match(await take.approve(), /^Change who can use this account\?\n/);
  await take.execute();
  assert.equal((await row()).ownerMemberId, owner.memberId);
});

const DEPARTMENT_ACTIONS = [
  // Its type says read and its title says otherwise, and one has no type at all.
  { actionId: "github.archive_thread", service, operationType: "read", displayName: "Archive thread" },
  { actionId: "github.run_query", service, operationType: "read", displayName: "Run GraphQL query" },
  { actionId: "github.sync_inbox", service, displayName: "Sync inbox" },
];

/** Olivia's account is Finance's. The mate and the admin's department differ per test. A move is confirmed unless a test says otherwise. */
async function departmentSetup(t: TestContext) {
  const s = await setup(t);
  actions.push(...DEPARTMENT_ACTIONS as typeof actions);
  t.after(() => { actions.length = 2; });
  const move = (who: Person, department: string | null, confirmedDepartment = department) =>
    db.update(tables.member).set({ department, confirmedDepartment }).where(eq(tables.member.id, who.memberId));
  const toDepartment = (expectedScope = "personal", department = "finance") => s.patch(s.owner, { scope: "department", expectedScope, department });
  await move(s.owner, "finance");
  await move(s.mate, "finance");
  const seen = async (who: Person) => (await listConnectionAccounts(s.orgId, service, who.userId, undefined, { department: true })).map((account) => account.id);
  return { ...s, move, toDepartment, seen };
}

test("a department's account can be read by its members in their own chats, and by nobody else", async (t) => {
  const { owner, mate, peer, admin, id, move, toDepartment, seen, visible, chat, run, tools, request, patch, calls, row } = await departmentSetup(t);
  assert.deepEqual(await toDepartment(), { status: 200, body: { scope: "personal", accessScope: "department" } });
  assert.deepEqual([(await row()).department, (await row()).ownerMemberId], ["finance", owner.memberId]);
  const accounts = async (who: Person) => {
    const found = await tools.connector_search_actions.execute({ q: "issues" }, chat(who)) as { actions: { accounts: { sharedWithDepartment?: string }[] }[] };
    return found.actions.flatMap((action) => action.accounts);
  };
  assert.match((await accounts(mate))[0]!.sharedWithDepartment!, /Read actions only/);
  assert.equal((await accounts(owner))[0]!.sharedWithDepartment, undefined);
  for (const input of [{ actionId: read }, { actionId: read, account: label, scope: "personal" }]) {
    assert.equal((await run(chat(mate), input))?.userId, owner.memberId, "it runs on the owner's sign-in");
  }
  await setConnectionToolPolicy({ connectionId: id, actionId: send, mode: "auto", updatedByUserId: owner.userId });
  await run(chat(owner), message);

  const before = calls.length;
  await move(peer, "sales");
  // Not in the department, in none, and "other", which also stands for people who never chose. An admin is no exception.
  // Neither does Finance itself while an admin has not confirmed it, or confirmed another one.
  for (const [who, department, confirmed] of [[peer, "sales", "sales"], [peer, null, null], [peer, "other", "other"], [admin, null, null], [admin, "marketing", "marketing"],
    [peer, "finance", null], [admin, "finance", null], [peer, "finance", "sales"], [peer, "sales", "finance"]] as const) {
    await move(who, department, confirmed);
    assert.deepEqual([await seen(who), await visible(who), await accounts(who)], [[], [], []], `${department} ${confirmed}`);
    await assert.rejects(run(chat(who), { actionId: read, scope: "personal" }), SIGN_IN);
    await assert.rejects(run(chat(who), { actionId: read, account: label, scope: "personal" }), SIGN_IN);
    for (const route of [readTools, disconnect]) assert.equal((await request(route, who)).status, 404);
    for (const body of [{ label: "Mine" }, { scope: "team", expectedScope: "department" }, { scope: "department", expectedScope: "department", department: "finance" }]) {
      assert.equal((await patch(who, body)).status, 404);
    }
  }
  assert.equal(calls.length, before);

  // Changing the department counts from the next call, in both directions.
  await move(peer, "finance");
  await run(chat(peer));
  await move(peer, "sales");
  await assert.rejects(run(chat(peer), { actionId: read, scope: "personal" }), SIGN_IN);
  assert.deepEqual(await visible(owner), [id]);
});

test("choosing a department opens its accounts only after an admin of the team confirmed that one", async (t) => {
  const { orgId, owner, mate, peer, admin, id, move, toDepartment, seen, chat, run, tools, request, row } = await departmentSetup(t);
  await withCatalog(t);
  await toDepartment();
  const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
  const send = (who: Person, body: unknown) => new Request("http://localhost", { method: "PATCH", headers: { "x-test-user": who.userId }, body: JSON.stringify(body) });
  const choose = async (who: Person, department: string | null) => answer(await chooseDepartment(send(who, { department }), { params: Promise.resolve({ orgId }) }));
  const confirm = async (by: Person, who: Person, body: unknown = { department: "finance", confirmed: true }, team = orgId) =>
    answer(await confirmDepartment(send(by, body), { params: Promise.resolve({ orgId: team, memberId: who.memberId }) }));
  const page = async (who: Person) => {
    const body = await listServiceAccounts({ organizationId: orgId, userId: who.userId, role: "member" }, service);
    assert.ok(!("ok" in body));
    return { department: body.department, accounts: body.accounts.length };
  };
  const waiting = { status: 200, body: { department: "finance", departmentWaiting: true } }, open = { status: 200, body: { department: "finance", departmentWaiting: false } };
  const closed = async (who: Person) => {
    assert.deepEqual([await seen(who), await page(who)], [[], { department: null, accounts: 0 }]);
    const found = await tools.connector_search_actions.execute({ q: "issues" }, chat(who)) as { actions: { accounts: unknown[] }[] };
    assert.deepEqual(found.actions.flatMap(({ accounts }) => accounts), []);
    await assert.rejects(run(chat(who), { actionId: read, account: label, scope: "personal" }), SIGN_IN);
    assert.equal((await request(readTools, who)).status, 404);
  };
  const reads = async (who: Person) => {
    assert.deepEqual([await seen(who), await page(who)], [[id], { department: "finance", accounts: 1 }]);
    assert.equal((await run(chat(who)))?.userId, owner.memberId);
  };

  await move(mate, null);
  assert.deepEqual(await choose(mate, "finance"), waiting);
  await closed(mate);

  // Only an admin of this team can confirm, and only the department the member is in.
  const otherOrg = await makeTestOrg(), outsider: Person = { userId: await makeTestUser(), memberId: "" };
  t.after(async () => { await dropTestOrgs([otherOrg]); await dropTestUsers([outsider.userId]); });
  await makeTestMember(otherOrg, outsider.userId);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.organizationId, otherOrg));
  assert.deepEqual([(await confirm(mate, mate)).status, (await confirm(peer, mate)).status, (await confirm(owner, mate)).status], [403, 403, 403]);
  assert.deepEqual([(await confirm(outsider, mate)).status, (await confirm(outsider, mate, undefined, otherOrg)).status], [404, 404]);
  assert.equal((await confirm(admin, { userId: "", memberId: "nobody" })).status, 404);
  for (const body of [null, {}, { department: "finance" }, { confirmed: true }, { department: "finance", confirmed: "yes" }, { department: null, confirmed: true },
    { department: "other", confirmed: true }, { department: "legal", confirmed: true }, { department: "finance", confirmed: true, role: "admin" }]) {
    assert.equal((await confirm(admin, mate, body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await confirm(admin, mate, { department: "sales", confirmed: true }), { status: 409, body: { error: "conflict" } });
  await closed(mate);

  assert.deepEqual(await confirm(admin, mate), open);
  await reads(mate);
  assert.deepEqual(await choose(mate, "finance"), open, "saving the same one again changes nothing");
  await reads(mate);

  // Changing department ends it, and coming back needs an admin again.
  assert.deepEqual((await choose(mate, "sales")).body, { department: "sales", departmentWaiting: true });
  await closed(mate);
  assert.deepEqual(await choose(mate, "finance"), waiting);
  await closed(mate);
  // Neither clearing it nor becoming an admin confirms anything.
  await choose(mate, null);
  await choose(mate, "finance");
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, mate.memberId));
  await closed(mate);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, mate.memberId));

  // An admin can take a confirmation back.
  await confirm(admin, mate);
  await reads(mate);
  assert.deepEqual(await confirm(admin, mate, { department: "finance", confirmed: false }), waiting);
  await closed(mate);

  // An admin's own choice counts as confirmed at once, and stays so when they stop being an admin.
  assert.deepEqual(await choose(admin, "finance"), open);
  await reads(admin);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, admin.memberId));
  await reads(admin);
  assert.deepEqual((await choose(admin, "marketing")).body, { department: "marketing", departmentWaiting: true });
  await closed(admin);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, admin.memberId));

  // An owner shares only with a department they are confirmed in. What they shared before stays theirs to change.
  assert.deepEqual((await choose(owner, "sales")).body, { department: "sales", departmentWaiting: true });
  assert.equal((await toDepartment("department", "sales")).status, 409);
  assert.deepEqual([(await row()).department, (await page(owner))], ["finance", { department: null, accounts: 1 }]);
  await confirm(admin, owner, { department: "sales", confirmed: true });
  assert.equal((await toDepartment("department", "sales")).status, 200);
  assert.equal((await row()).department, "sales");
});

test("a department's members run only what certainly reads", async (t) => {
  const { owner, mate, id, toDepartment, chat, run, ask, tools, request, calls, connect } = await departmentSetup(t);
  await toDepartment();
  const denied = /for reading only.*Olivia can run it|did not identify the action's operation type/;
  for (const actionId of [send, ...DEPARTMENT_ACTIONS.map((action) => action.actionId)]) {
    // Neither the owner's Auto nor an approval opens a change.
    await setConnectionToolPolicy({ connectionId: id, actionId, mode: "auto", updatedByUserId: owner.userId });
    for (const input of [{ actionId, input: {} }, { actionId, input: {}, account: label, scope: "personal" }]) {
      await assert.rejects(run(chat(mate), input), denied, actionId);
      assert.match(JSON.stringify(await Promise.resolve(ask(tools.connector_execute_action, input, chat(mate)).request()).catch((error) => error.message)), denied, actionId);
    }
  }
  assert.equal(calls.length, 0);
  // The owner's own setting still limits a read.
  await setConnectionToolPolicy({ connectionId: id, actionId: read, mode: "off", updatedByUserId: owner.userId });
  await assert.rejects(run(chat(mate)), /turned off/);
  await setConnectionToolPolicy({ connectionId: id, actionId: read, mode: "auto", updatedByUserId: owner.userId });

  // One card for several changes is no way around it, and neither is an action approved ahead for a task.
  const items = [1, 2].map(() => message);
  await assert.rejects(async () => tools.connector_execute_batch.execute({ service, scope: "personal", account: label, items } as never, { ...chat(mate), approval: {} } as ToolContext), denied);
  for (const actionId of [send, read]) {
    await assert.rejects(taskActionReview(chat(mate).session)!.review(chat(mate).session.auth, [{ actionId, account: label, scope: "personal", fixed: {}, variable: [] }] as never, "personal", AbortSignal.timeout(30_000)), /department/, actionId);
  }

  // The catalog of the tools page needs every type.
  actions.pop();
  const view = await request(readTools, mate);
  assert.deepEqual([view.status, view.body.canManage], [200, false]);
  const modes = Object.fromEntries(view.body.tools.map((tool: { actionId: string; effectiveMode: string }) => [tool.actionId, tool.effectiveMode]));
  assert.equal(modes[read], "auto");
  for (const { actionId } of actions) if (actionId !== read) assert.equal(modes[actionId], "off", actionId);
  assert.equal((await request(saveTools, mate, { actionId: read, mode: "off" })).status, 403);

  // With an account of their own the change runs there and never on the department's.
  await connect(mate.memberId, "My own", mate.userId);
  await setConnectionToolPolicy({ connectionId: (await listConnectionAccounts((await db.query.connection.findFirst({ where: { id } }))!.organizationId, service, mate.userId))[0]!.id, actionId: send, mode: "auto", updatedByUserId: mate.userId });
  assert.equal((await run(chat(mate), message))?.userId, mate.memberId);
  await assert.rejects(run(chat(mate), { ...message, account: label, scope: "personal" }), denied);
});

test("a department's account stays out of rooms, shared chats, tasks, goals and events", async (t) => {
  const { f, orgId, owner, mate, toDepartment, chat, run, tools, calls } = await departmentSetup(t);
  await toDepartment();
  const search = async (context: unknown) => {
    const found = await tools.connector_search_actions.execute({ q: "issues" }, context as ToolContext) as { actions?: { accounts: unknown[] }[] };
    return (found.actions ?? []).flatMap((action) => action.accounts);
  };
  const marked = (attributes: Record<string, string>) => {
    const context = chat(mate);
    const current = { ...context.session.auth.current!, attributes: { ...context.session.auth.current!.attributes, ...attributes } };
    return { ...context, session: { ...context.session, auth: { current, initiator: current } } } as unknown as ToolContext;
  };
  f.room.members = ["UBOT", "USENDER"];
  assert.notEqual((await search(f.makeContext("DDIRECT"))).length, 0, "a one-to-one Slack chat");
  f.room.members = ["UBOT", "ULISTENER"];
  const places = {
    public: f.makeContext("CROOM"), private: f.makeContext("CPRIVATE"), group: f.makeContext("GROOM"),
    "shared goal chat": marked({ webAudience: "team" }), "event run": marked({ eventRunId: randomUUID() }), introduction: marked({ webIntroduction: "true" }),
    "scheduled step": marked({ scheduledSegmentId: randomUUID() }), "goal check": marked({ goalId: randomUUID() }),
    "personal task": (await scheduledToolsContext(f, "web", "personal")).ctx, "team task": (await scheduledToolsContext(f, "web", "org")).ctx,
  };
  for (const [place, context] of Object.entries(places)) {
    assert.deepEqual(await search(context).catch(() => []), [], place);
    for (const input of [{ actionId: read }, { actionId: read, account: label }, { actionId: read, account: label, scope: "personal" }]) await assert.rejects(run(context, input), place);
  }
  assert.equal(calls.length, 0);
  // An action the member had approved for a task no longer counts.
  const [account] = await listConnectionAccounts(orgId, service, mate.userId, undefined, { department: true });
  const consent = { approvedByUserId: mate.userId, connectedAccountId: account!.connectedAccountId } as Parameters<typeof approverMayUse>[0];
  for (const visibility of ["personal", "org"]) assert.equal(await approverMayUse(consent, { organizationId: orgId, visibility }, account!, [read]), false);
  assert.equal(await approverMayUse({ ...consent, approvedByUserId: owner.userId }, { organizationId: orgId, visibility: "personal" }, account!, [read]), true);

  // A caller has to ask for them, and an external or personal-only chat never gets them even then.
  assert.deepEqual(await chatConnectionAccounts(orgId, mate.userId, false, service), []);
  assert.deepEqual(await chatConnectionAccounts(orgId, mate.userId, true, service, false, true), []);
  assert.deepEqual(await chatConnectionAccounts(orgId, null, false, service, true, true), []);
  const summary = (department: boolean) => activeConnectedSummary({ orgId, userId: mate.userId, department, includeMcp: false, env: process.env });
  assert.deepEqual((await summary(false)).accounts, []);
  assert.match(formatConnectedSummaryForPrompt(await summary(true)) ?? "", /shared by Olivia with the department, read only/);
  assert.equal((await run(chat(owner)))?.userId, owner.memberId);
});

test("a department's account is not used by email, where the owner's own account still is", async (t) => {
  const { orgId, owner, mate, toDepartment, run, tools, calls } = await departmentSetup(t);
  await toDepartment();
  const settings = { WAKA_EMAIL_ADDRESS: "waka@example.test", WAKA_EMAIL_ORGS: orgId, RESEND_API_KEY: "fixture",
    RESEND_EMAIL_DOMAIN: "example.test", RESEND_WEBHOOK_SECRET: "whsec_fixture" };
  const before = Object.fromEntries(Object.keys(settings).map((name) => [name, process.env[name]]));
  Object.assign(process.env, settings);
  t.after(() => { for (const [name, value] of Object.entries(before)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  const mail = async (who: Person) => {
    const email = `${who.userId}@example.test`.toLowerCase();
    await db.update(tables.user).set({ email, emailVerified: true }).where(eq(tables.user.id, who.userId));
    const current = emailAuth({ orgId, email, ...who }, { emailThreadId: randomUUID() });
    return { session: { id: randomUUID(), auth: { current, initiator: current } }, callId: randomUUID(),
      abortSignal: AbortSignal.timeout(30_000), getToken } as unknown as ToolContext;
  };
  const found = async (context: ToolContext) => {
    const { actions } = await tools.connector_search_actions.execute({ q: "issues" }, context) as { actions?: { accounts: unknown[] }[] };
    return (actions ?? []).flatMap((action) => action.accounts).length;
  };
  // The owner's own mail works, so the refusal below is about the department and not about email.
  const own = await mail(owner);
  assert.notEqual(await found(own), 0);
  assert.equal((await run(own))?.userId, owner.memberId);

  const theirs = await mail(mate), count = calls.length;
  assert.equal(await found(theirs), 0);
  for (const input of [{ actionId: read }, { actionId: read, account: label, scope: "personal" }]) await assert.rejects(run(theirs, input), /Connecting an account is not available in this chat/);
  assert.equal(calls.length, count);

  const identity = { orgId, memberId: mate.memberId, userId: mate.userId };
  const allowed = MEMBER_AUTHENTICATORS.filter((name) => departmentAccountsAllowed({ current: memberAuth(name, identity) } as Parameters<typeof departmentAccountsAllowed>[0], "direct"));
  assert.deepEqual(allowed, MEMBER_AUTHENTICATORS.filter((name) => name !== "waka-email"));
});

test("an approval that waits is checked against the department again", async (t) => {
  const { owner, mate, id, move, toDepartment, chat, run, ask, tools, calls, patch } = await departmentSetup(t);
  await toDepartment();
  await setConnectionToolPolicy({ connectionId: id, actionId: read, mode: "ask", updatedByUserId: owner.userId });
  const wait = async () => {
    const card = ask(tools.connector_execute_action, { actionId: read }, chat(mate));
    assert.equal(await card.request(), "user-approval");
    await card.respond();
    return card;
  };
  await run((await wait()).approved);
  const before = calls.length;
  const moved = await wait();
  await move(mate, "sales");
  await assert.rejects(run(moved.approved), /./);
  await move(mate, "finance");
  const stopped = await wait();
  assert.equal((await patch(owner, { scope: "personal", expectedScope: "department" })).status, 200);
  await assert.rejects(run(stopped.approved), /./);
  assert.equal(calls.length, before);

  // A teammate who could change things with it loses that when the account goes to the department instead.
  await patch(owner, { accessScope: "shared", sharedMemberIds: [mate.memberId] });
  const change = ask(tools.connector_execute_action, outside, chat(mate));
  assert.equal(await change.request(), "user-approval");
  await change.respond();
  assert.equal((await toDepartment("shared")).status, 200);
  await assert.rejects(run(change.approved, outside), /./);
  assert.equal(calls.length, before);
});

test("only the owner manages a department's account", async (t) => {
  const { orgId, owner, mate, admin, id, move, toDepartment, chat, ask, tools, request, patch, row } = await departmentSetup(t);
  await move(admin, "finance");
  await toDepartment();
  const before = await row();
  for (const who of [mate, admin]) {
    for (const body of [{ label: "Mine" }, { scope: "team", expectedScope: "department" }, { scope: "personal", expectedScope: "department" },
      { scope: "department", expectedScope: "department", department: "finance" }, { sharedMemberIds: [who.memberId] }, { leaveShared: true }]) {
      assert.equal((await patch(who, body)).status, 404, JSON.stringify(body));
    }
    assert.equal((await request(disconnect, who)).status, 404);
    const role = who === admin ? "admin" : "member";
    assert.equal((await startCatalogOAuth({ organizationId: orgId, userId: who.userId, role }, service, { connectionId: id }) as { ok: boolean }).ok, false);
    assert.equal(await chatConnectSummary({ orgId, ...who, service, scope: "personal", connectionId: id }), null);
    const target = { service, account: label, scope: "personal" as const }, context = chat(who);
    await assert.rejects(async () => tools.connector_disconnect!.execute(target, { ...context, approval: {} } as ToolContext));
    await assert.rejects(async () => tools.connector_connect.execute(target, context), /Only Olivia/);
    const update = ask(tools.connector_update_tool_permissions!, { ...target, changes: [{ actionId: send, mode: "auto" }] }, context);
    assert.match(JSON.stringify(await update.request()), /denied.*Only Olivia/);
  }
  assert.deepEqual(await row(), before);
  assert.equal((await patch(owner, { label: "Books" })).status, 200);
});

test("only the owner's own department at that moment can be chosen, and every change of access leaves nothing behind", async (t) => {
  const { owner, mate, peer, move, toDepartment, seen, visible, share, grants, patch, row, admin, connect } = await departmentSetup(t);
  await share(peer);
  // Not theirs, not a department, or none at all.
  for (const [own, sent, status] of [["finance", "sales", 409], ["finance", "legal", 400], ["other", "other", 400], [null, "finance", 409]] as const) {
    await move(owner, own);
    assert.equal((await toDepartment("shared", sent)).status, status, `${own} ${sent}`);
  }
  assert.equal((await patch(owner, { scope: "department", expectedScope: "shared" })).status, 400);
  assert.equal((await patch(owner, { scope: "team", expectedScope: "shared", department: "finance" })).status, 400);
  await move(owner, "finance");
  assert.equal((await toDepartment("personal")).status, 409, "the form showed another access");
  assert.deepEqual((await grants()).length, 1);

  assert.equal((await toDepartment("shared")).status, 200);
  assert.deepEqual([await grants(), await visible(peer), await seen(mate)], [[], [], await seen(owner)]);
  await share(peer);
  assert.deepEqual([(await row()).department, await seen(mate), (await seen(peer)).length], [null, [], 1]);
  await toDepartment("shared");
  assert.equal((await patch(owner, { scope: "personal", expectedScope: "department" })).status, 200);
  assert.deepEqual([(await row()).department, await seen(mate), await seen(peer)], [null, [], []]);
  await toDepartment();
  assert.equal((await patch(owner, { scope: "team", expectedScope: "department" })).status, 200);
  assert.deepEqual([(await row()).department, (await row()).ownerMemberId, (await seen(peer)).length], [null, null, 1]);

  // Every department can be shared with, except "other".
  await patch(owner, { scope: "personal", expectedScope: "team" });
  for (const department of DEPARTMENTS) {
    await move(owner, department);
    await move(mate, department);
    const saved = (await toDepartment((await row()).department ? "department" : "personal", department)).status;
    assert.deepEqual([saved, (await seen(mate)).length], department === "other" ? [400, 0] : [200, 1], department);
  }

  // An admin who takes a team account back to their department becomes its owner, as with the other choices.
  const company = await connect(null, "Company");
  await db.update(tables.connection).set({ allowExternalChannels: true }).where(eq(tables.connection.id, company));
  await move(admin, "sales");
  assert.equal((await patch(admin, { scope: "department", expectedScope: "team", department: "sales" }, company)).status, 200);
  const taken = await db.query.connection.findFirst({ where: { id: company } }).then(requireRow);
  assert.deepEqual([taken.ownerMemberId, taken.department, taken.allowExternalChannels], [admin.memberId, "sales", false]);
});

test("the team's admins hear once of each change to a department, unless an admin made it", async (t) => {
  const { orgId, id, owner, mate, peer, admin, join, connect, move, toDepartment, seen, visible, share, patch, emails, row } = await departmentSetup(t);
  Object.assign(process.env, { RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example" });
  const second = await join("Second", "admin");
  const address = async (who: Person) => {
    const email = `${who.userId}@example.org`;
    await db.update(tables.user).set({ email, emailVerified: true, locale: "en" }).where(eq(tables.user.id, who.userId));
    return email;
  };
  const admins = [await address(admin), await address(second)].sort();
  for (const who of [owner, mate, peer]) await address(who);
  /** Who got which email since the last look. */
  const sent = () => emails.splice(0).map(({ to, subject }) => `${subject} -> ${to[0]}`).sort();
  const told = (department: string) => admins.map((email) => `Olivia shared Github with ${department} -> ${email}`);
  await move(peer, "marketing");

  // Refused saves and the other choices tell nobody.
  assert.equal((await toDepartment("personal", "sales")).status, 409);
  await share(peer);
  assert.deepEqual(sent(), []);

  assert.equal((await toDepartment("shared")).status, 200);
  const [email] = emails;
  assert.deepEqual(sent(), told("Finance"));
  // The account stays hidden from admins outside the department, so its name is not in the email, nor anything about the sign-in.
  const { connectedAccountId } = await row();
  for (const hidden of [label, id, connectedAccountId!, owner.memberId]) assert.ok(!`${email!.subject}${email!.text}${email!.html}`.includes(hidden), hidden);
  assert.match(email!.text, new RegExp(`https://waka\\.example/members\\?org=${orgId}`));

  // Saving the same again, and a second save at the same moment.
  assert.equal((await toDepartment("department")).status, 200);
  assert.deepEqual(sent(), []);
  assert.equal((await patch(owner, { scope: "personal", expectedScope: "department" })).status, 200);
  assert.deepEqual(sent(), []);
  assert.deepEqual((await Promise.all([toDepartment(), toDepartment()])).map(({ status }) => status).sort(), [200, 409]);
  assert.deepEqual(sent(), told("Finance"));

  // Being told gives no access: only the department reads with it.
  assert.deepEqual([await seen(mate), await seen(peer), await seen(admin), await seen(second)], [[id], [], [], []]);
  assert.deepEqual([await visible(mate), await visible(peer), await visible(admin)], [[], [], []]);

  // Another department is a change too, and so is coming back from the whole team.
  await move(owner, "sales");
  assert.equal((await toDepartment("department", "sales")).status, 200);
  assert.deepEqual(sent(), told("Sales"));
  assert.deepEqual([await seen(mate), await seen(peer)], [[], []]);
  assert.equal((await patch(owner, { scope: "team", expectedScope: "department" })).status, 200);
  assert.deepEqual(sent(), []);
  assert.equal((await toDepartment("team", "sales")).status, 200);
  assert.deepEqual(sent(), told("Sales"));

  // An admin's own change is told to nobody, not to the other admin either.
  await move(admin, "finance");
  const own = await connect(admin.memberId, "Admin's own", admin.userId);
  assert.equal((await patch(admin, { scope: "department", expectedScope: "personal", department: "finance" }, own)).status, 200);
  assert.deepEqual([sent(), await seen(mate)], [[], [own]]);
});

test("the owner changes a department's account from chat without losing track of who has it", async (t) => {
  const { owner, mate, id, toDepartment, chat, tools, seen, row } = await departmentSetup(t);
  await withCatalog(t);
  await toDepartment();
  const manage = (input: Record<string, unknown>) => approvalCard(tools.connector_manage_account!, { service, account: label, language: "en", ...input }, chat(owner));
  assert.match(await manage({ action: "share", teammates: ["Peer"] }).denial(), /shared with this person's department.*Integrations/);
  assert.equal((await row()).department, "finance");
  const team = manage({ action: "share_team" });
  assert.match(await team.approve(), /My department/);
  await team.execute();
  assert.deepEqual([(await row()).department, (await row()).ownerMemberId, (await seen(mate)).length], [null, null, 1]);
  await db.update(tables.connection).set({ ownerMemberId: owner.memberId }).where(eq(tables.connection.id, id));
  await toDepartment();
  const personal = manage({ action: "make_personal" });
  assert.match(await personal.approve(), /My department/);
  await personal.execute();
  assert.deepEqual([(await row()).department, (await row()).ownerMemberId, await seen(mate)], [null, owner.memberId, []]);
});

test("account pages list a department's account for its members, count it and name no other member", async (t) => {
  const { orgId, owner, mate, peer, admin, move, toDepartment } = await departmentSetup(t);
  await withCatalog(t);
  await toDepartment();
  const page = async (who: Person, role = "member") => {
    const body = await listServiceAccounts({ organizationId: orgId, userId: who.userId, role }, service);
    assert.ok(!("ok" in body));
    return body;
  };
  const own = await page(owner), theirs = await page(mate);
  assert.deepEqual([own.department, own.accounts[0]!.accessScope, own.accounts[0]!.department, own.accounts[0]!.canManage], ["finance", "department", "finance", true]);
  const [account] = theirs.accounts;
  assert.deepEqual([account!.isOwner, account!.canManage, account!.canShareToTeam, account!.sharedBy?.name, account!.sharedWith], [false, false, false, "Olivia", []]);
  await move(peer, "other");
  for (const [who, role] of [[peer, "member"], [admin, "admin"]] as const) {
    const body = await page(who, role);
    assert.deepEqual([body.accounts, body.department], [[], null]);
  }
  const counts = async (who: Person) => {
    const body = await listConnectorCatalog({ organizationId: orgId, userId: who.userId, role: "admin" });
    assert.ok(!("ok" in body));
    const { active, department, shared, personal } = body.services.find((item) => item.service === service)!.accounts;
    return [active, department.active, shared.active, personal.active];
  };
  assert.deepEqual([await counts(owner), await counts(mate), await counts(admin)], [[1, 1, 0, 0], [1, 1, 0, 0], [0, 0, 0, 0]]);
});

test("a department's account goes with its owner and stays when a member leaves", async (t) => {
  const { owner, mate, id, toDepartment, seen } = await departmentSetup(t);
  await toDepartment();
  await db.delete(tables.member).where(eq(tables.member.id, mate.memberId));
  assert.deepEqual(await seen(owner), [id]);
  assert.deepEqual(await seen(mate), []);
  await db.delete(tables.member).where(eq(tables.member.id, owner.memberId));
  assert.equal(await db.$count(tables.connection, eq(tables.connection.id, id)), 0);
});
