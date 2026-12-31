import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import type { TeamsHandle, TeamsMessageActivity } from "eve/channels/teams";

import { GET, PATCH } from "../../app/api/orgs/[orgId]/channels/teams/settings/route";
import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { disconnectTeams } from "../../lib/api/teams-connection";
import { readTeamsAccess, saveTeamsAccess, teamsAccess } from "../../lib/teams-access";
import toolset from "../tools/workspace_settings";
import { approvalCard } from "./approval-fixture";
import { resolveTurnModel } from "./model-selection";
import { admitTeamsMessage, currentTeamsSender } from "./teams-member";
import { rememberTeamsRoom, saveTeamsChannelModel, teamsChannelRooms, trackTeamsRooms } from "./teams-rooms";
import { memberAuth } from "./whatsapp-auth";

after(async () => { await db.$client.end(); });

const FAST = "anthropic/claude-haiku-5.5", DEEP = "anthropic/claude-opus-5.6";
const refused = (orgId: string) => `Your Setall admin limits who can use Setall in Teams. To get access, ask Dana Admin. [Admins can add people here](https://example.test/channels/teams?org=${orgId})`;
const sales = "19:sales@thread.tacv2", deals = "19:deals@thread.tacv2", ops = "19:ops@thread.tacv2", secret = "19:secret@thread.tacv2";

async function workspace(t: TestContext) {
  const orgId = randomUUID(), tenant = randomUUID(), connectionId = randomUUID(), adminId = randomUUID(), staffId = randomUUID();
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    BETTER_AUTH_URL: "https://example.test", CHANNEL_SECRET_KEY: randomUUID(), WAKA_MODEL: "", WAKA_MODEL_BASE_URL: "" });
  const users = [{ id: adminId, name: "Dana Admin", email: adminId + "@example.test", emailVerified: true },
    { id: staffId, name: "Sam", email: staffId + "@example.test", emailVerified: true }];
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
    const joined = await db.query.member.findMany({ where: { organizationId: orgId }, columns: { userId: true } });
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, [...users.map(u => u.id), ...joined.map(m => m.userId)]));
  });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId, replyLanguage: "en" });
  await db.insert(tables.user).values(users);
  await db.insert(tables.member).values([{ id: adminId, userId: adminId, organizationId: orgId, role: "admin" as const },
    { id: staffId, userId: staffId, organizationId: orgId, role: "member" as const }]);
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenant, botId: "bot", serviceUrl });
  const admin = { organizationId: orgId, userId: adminId }, staff = { organizationId: orgId, userId: staffId };
  return { orgId, tenant, connectionId, admin, staff, users, serviceUrl };
}

test("access lists decide who can use Setall in Teams, and refused people learn whom to ask", async t => {
  const w = await workspace(t);
  const events = captureProductEvents(t);
  const set = (access: "allow" | "block" | null, ...emails: string[]) => saveTeamsAccess(w.admin, { connectionId: w.connectionId, emails, access });
  const person = (email: string) => ({ id: email, aadObjectId: randomUUID(), userRole: "user", tenantId: w.tenant, name: "Pat", email, userPrincipalName: email });
  const sam = person(w.users[1]!.email), newcomer = person(randomUUID() + "@example.test");
  let profile = sam;
  const target = { conversationType: "personal", request: async () => ({ ok: true, body: profile }) } as unknown as TeamsHandle;
  const notices: string[] = [];
  const ask = async (from: typeof sam, text = "hello") => {
    profile = from;
    return admitTeamsMessage({ id: randomUUID(), scope: "personal", type: "message", text, tenantId: w.tenant, conversation: { id: "dm-" + from.id },
      from, recipient: { id: "bot" }, serviceUrl: w.serviceUrl, raw: { from }, channelData: {}, isBotMentioned: false, mentions: [], attachments: [],
    } as TeamsMessageActivity, target, async notice => { notices.push(notice); });
  };
  const reply = () => currentTeamsSender({ conversation: { id: "dm-" + sam.id }, scope: "personal", from: sam, recipient: { id: "bot" } } as never,
    target, { teamsTenantId: w.tenant, userId: w.staff.userId });

  assert.ok(await ask(sam), "without lists, access is unchanged");
  assert.equal(await saveTeamsAccess(w.staff, { connectionId: w.connectionId, emails: [sam.email], access: "allow" }), "forbidden");
  assert.equal(await saveTeamsAccess(w.admin, { connectionId: randomUUID(), emails: [sam.email], access: "allow" }), "stale");
  await set("allow", w.users[0]!.email);
  const saved = await events.next();
  assert.deepEqual(ownProperties(saved), { product: "waka", source: "web", org_id: w.orgId, channel: "teams", policy_kind: "access_list", enabled: true });
  assert.equal(await ask(sam), null);
  assert.deepEqual(notices.splice(0), [refused(w.orgId)]);
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", source: "agent", org_id: w.orgId,
    channel: "teams", reason: "not_listed", audience_class: "direct" });
  assert.equal(await reply(), false, "an answer still being written is not delivered either");

  // Neither list applies to an admin, whether they are missing from one or named on the other.
  const role = (value: "admin" | "member") => db.update(tables.member).set({ role: value }).where(eq(tables.member.id, w.staff.userId));
  await role("admin");
  assert.ok(await ask(sam));
  assert.equal(await reply(), true);
  await set("block", sam.email);
  assert.ok(await ask(sam));
  assert.equal(await reply(), true);
  assert.equal(await ask({ ...sam, userPrincipalName: "other@example.test" }), null, "a profile that is not verified as the admin stays blocked");
  await role("member");
  assert.equal(await ask(sam), null);
  assert.equal(await reply(), false);
  await set(null, sam.email);
  notices.length = 0;

  // Being listed is the admin's approval, even while automatic joining is off.
  await db.update(tables.teamsConnection).set({ allowAutoJoin: false }).where(eq(tables.teamsConnection.id, w.connectionId));
  assert.equal(await ask(newcomer), null);
  await set("allow", newcomer.email.toUpperCase().toLowerCase(), sam.email);
  assert.ok(await ask(newcomer));
  assert.ok(await ask(sam));
  assert.equal(await reply(), true);

  await set("block", sam.email);
  assert.deepEqual(await readTeamsAccess(w.connectionId), { allowed: [w.users[0]!.email, newcomer.email].sort(), blocked: [sam.email] });
  assert.equal(await ask(sam), null);
  // Either directory name is enough to block someone.
  assert.equal(await teamsAccess(w.connectionId, { email: "alias@example.test", userPrincipalName: sam.email.toUpperCase() }), "blocked");
  await set(null, sam.email, newcomer.email, w.users[0]!.email);
  assert.equal(await teamsAccess(w.connectionId, sam), "open");
});

test("each refused colleague in a room gets an answer, and only an internal room says why", async t => {
  const w = await workspace(t);
  const person = (name: string, userRole = "user") => ({ id: name, aadObjectId: randomUUID(), userRole, tenantId: w.tenant, name,
    email: name + "@example.test", userPrincipalName: name + "@example.test" });
  const ana = person("ana"), ben = person("ben"), guest = person("guest", "guest");
  let roster = [ana, ben];
  const target = { conversationType: "groupChat", replyToActivityId: "root", request: async (path: string) => ({ ok: true,
    body: path.endsWith("/members") ? roster : roster.find(one => path.endsWith("/members/" + one.id)) }) } as unknown as TeamsHandle;
  const notices: string[] = [];
  const ask = (from: typeof ana, room = "group") => admitTeamsMessage({ id: randomUUID(), scope: "groupChat", type: "message", text: "hello",
    tenantId: w.tenant, conversation: { id: room }, from, recipient: { id: "bot" }, serviceUrl: w.serviceUrl, raw: { from }, channelData: {},
    isBotMentioned: true, mentions: [], attachments: [] } as TeamsMessageActivity, target, async notice => { notices.push(notice); });
  await saveTeamsAccess(w.admin, { connectionId: w.connectionId, emails: [w.users[0]!.email], access: "allow" });

  for (const from of [ana, ben, ana, ben]) assert.equal(await ask(from), null);
  assert.deepEqual(notices.splice(0), [refused(w.orgId), refused(w.orgId)], "once per person in 10 minutes");

  roster = [ana, ben, guest];
  const other = person("other", "guest");
  roster.push(other);
  for (const from of [guest, other, guest]) assert.equal(await ask(from, "with-guest"), null);
  assert.equal(notices.length, 1, "outsiders share one answer");
  for (const from of [ana, ben, ana, ben]) assert.equal(await ask(from, "with-guest"), null);
  assert.equal(notices.length, 3, "an outsider does not use up a colleague's answer");
  assert.equal(new Set(notices).size, 1);
  assert.doesNotMatch(notices[0]!, /Dana|channels\/teams/);
});

test("Teams settings on Free expose only Sonnet and reject paid choices before looking up channels", async t => {
  const w = await workspace(t);
  process.env.WAKA_BILLING = "1";
  setSessionResolverForTests(async () => w.admin.userId);
  setActiveOrgResolverForTests(async () => w.orgId);
  t.after(() => { setSessionResolverForTests(); setActiveOrgResolverForTests(); });
  const params = { params: Promise.resolve({ orgId: w.orgId }) };
  const origin = "https://example.test";
  const settings = await GET(new Request(origin), params);
  assert.equal(settings.status, 200);
  assert.deepEqual((await settings.json()).catalog.map((m: { id: string }) => m.id), ["anthropic/claude-sonnet-5.6"]);
  const denied = await PATCH(new Request(origin, {
    method: "PATCH", headers: { origin },
    body: JSON.stringify({ connectionId: w.connectionId, channelId: deals, defaultModel: DEEP }),
  }), params);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "paid_plan_required" });
});

test("a channel model applies in that Teams channel only, and follows Setall and the connection", async t => {
  const w = await workspace(t);
  const channelRaw = (team: string) => ({ channelData: { team: { id: team } } });
  await rememberTeamsRoom(w.connectionId, deals, channelRaw(sales));
  await rememberTeamsRoom(w.connectionId, "group", {});
  const lifecycle = (team: string, fields: object) => trackTeamsRooms({ type: "conversationUpdate", channelId: "msteams", recipient: { id: "bot" },
    conversation: { id: team }, channelData: { tenant: { id: w.tenant }, team: { id: team } }, ...fields });
  await lifecycle(ops, { membersAdded: [{ id: "someone" }] });
  assert.equal(await db.$count(tables.teamsRoom, eq(tables.teamsRoom.connectionId, w.connectionId)), 1);
  await lifecycle(ops, { membersAdded: [{ id: "bot" }] });

  const save = (channelId: string, defaultModel: string | null, actor = w.admin) =>
    saveTeamsChannelModel(actor, { connectionId: w.connectionId, channelId, teamId: sales, defaultModel });
  const events = captureProductEvents(t);
  assert.equal(await save(deals, FAST, w.staff), "forbidden");
  assert.equal(await save(deals, FAST), "changed");
  assert.equal(await save(deals, FAST), "unchanged");
  await assert.rejects(save(deals, "acme/unknown"), /Invalid channel model/);
  assert.equal((await events.next()).properties.setting_class, "channelModel");
  await events.none();
  await db.update(tables.member).set({ defaultModel: DEEP }).where(eq(tables.member.id, w.staff.userId));

  const model = async (type: string, conversation: string, extra: Record<string, string> = {}) => {
    const current = memberAuth("waka-teams", { orgId: w.orgId, userId: w.staff.userId, memberId: w.staff.userId }, {
      teamsConnectionId: w.connectionId, teamsTenantId: w.tenant, teamsConversationType: type, teamsConversationId: conversation, ...extra });
    return (await resolveTurnModel({ session: { id: randomUUID(), auth: { current, initiator: current } }, turn: { id: randomUUID(), input: [] },
      messages: async () => [], memo: (_key: unknown, run: () => unknown) => run() } as never, process.env)).modelId;
  };
  assert.equal(await model("channel", deals + ";messageid=1"), FAST);
  assert.equal(await model("channel", deals + ";messageid=1", { scheduledOccurrenceId: "run", scheduledSegmentId: "segment" }), FAST);
  assert.equal(await model("personal", "dm"), DEEP, "private chats keep the member's own model");
  assert.equal(await model("personal", deals), DEEP);
  assert.equal(await model("channel", sales), DEEP);

  await save(secret, DEEP); // Private: Teams does not list it.
  let teams = 200;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    const path = decodeURIComponent(pathname);
    if (path.includes(ops)) return new Response(null, { status: 403 });
    if (path.endsWith("/conversations")) return Response.json({ conversations: [{ id: sales }, { id: deals, name: "deals" }] }, { status: teams });
    return Response.json({ id: sales, name: "Sales" }, { status: teams });
  });
  const list = () => teamsChannelRooms(w.orgId, new AbortController().signal);
  const shared = { teamId: sales, teamName: "Sales" };
  assert.deepEqual(await list(), [
    { ...shared, id: deals, name: "deals", defaultModel: FAST },
    { ...shared, id: sales, name: "General", defaultModel: null },
  ]);
  process.env.WAKA_BILLING = "1";
  assert.equal(await save(deals, DEEP), "paid_plan_required");
  assert.equal(await model("channel", deals), "anthropic/claude-sonnet-5.6");
  assert.equal((await list())[0]?.defaultModel, null);
  process.env.WAKA_BILLING = "0";
  assert.equal(await model("channel", deals), FAST);
  teams = 500;
  await assert.rejects(list(), /teams_channels_unavailable/);

  await lifecycle(sales, { channelData: { tenant: { id: w.tenant }, team: { id: sales }, eventType: "channelDeleted", channel: { id: secret } } });
  assert.deepEqual((await db.query.teamsRoom.findMany({ where: { connectionId: w.connectionId } })).map(row => row.conversationId).sort(), [deals, ops].sort());
  await lifecycle(sales, { membersRemoved: [{ id: "bot" }] });
  assert.equal(await model("channel", deals), DEEP);
  await saveTeamsAccess(w.admin, { connectionId: w.connectionId, emails: ["a@example.test"], access: "block" });
  assert.equal(await disconnectTeams(w.admin, w.connectionId), "removed");
  assert.equal(await db.$count(tables.teamsRoom, eq(tables.teamsRoom.connectionId, w.connectionId)), 0);
  assert.equal(await db.$count(tables.teamsAccessEntry, eq(tables.teamsAccessEntry.connectionId, w.connectionId)), 0);
});

/** The admin and the member in a private web chat, with two Teams teams that both have a "deals" channel. */
async function chats(t: TestContext) {
  const w = await workspace(t);
  await rememberTeamsRoom(w.connectionId, deals, { channelData: { team: { id: sales } } });
  await rememberTeamsRoom(w.connectionId, ops, { channelData: { team: { id: ops } } });
  const teams = { deals: "deals", down: false };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (teams.down) return new Response(null, { status: 500 });
    const path = decodeURIComponent(pathname), team = path.includes(ops) ? ops : sales;
    if (!path.endsWith("/conversations")) return Response.json({ id: team, name: team === ops ? "Ops" : "Sales" });
    return Response.json({ conversations: team === ops ? [{ id: ops }, { id: "19:other", name: "deals" }] : [{ id: sales }, { id: deals, name: teams.deals }] });
  });
  const chat = (userId: string) => {
    const current = memberAuth("waka-web", { orgId: w.orgId, userId, memberId: userId }), turn = { id: randomUUID() };
    return { session: { id: randomUUID(), auth: { current, initiator: current }, turn }, turn, abortSignal: new AbortController().signal,
      memo: async (_key: unknown, read: () => unknown) => read() };
  };
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const admin = chat(w.admin.userId), staff = chat(w.staff.userId);
  const { workspace_settings: tool } = await requireEve("#dynamic/definition.js").dynamicEvaluate(toolset)(admin);
  const card = (input: Record<string, unknown>, context: unknown = admin) => approvalCard(tool, { language: "en", ...input }, context);
  const read = (context: unknown) => tool.execute({ action: "get_teams_settings" }, context);
  return { w, teams, admin, staff, tool, card, read };
}

test("an admin reads Teams settings and changes a channel's model in chat after approving a card that names it", async t => {
  const { w, teams, admin, staff, card, read } = await chats(t);
  const pick = (input: Record<string, unknown>) => ({ action: "set_teams_channel_model", ...input });
  await assert.rejects(read(staff), /Only a team admin/);
  assert.match(await card(pick({ channel: "deals", teamsTeam: "Sales", defaultModel: FAST }), staff).denial(), /Only a team admin/);
  const settings = await read(admin);
  assert.deepEqual(settings.access, { everyoneInTheTeam: true, adminsAlwaysAllowed: true, allowed: [], blocked: [] });
  assert.deepEqual(settings.channels.map((item: { team: string; name: string }) => item.team + "/" + item.name), ["Ops/deals", "Ops/General", "Sales/deals", "Sales/General"]);
  assert.match(await card(pick({ channel: "deals", defaultModel: FAST })).denial(), /Several Teams teams have this channel: Ops, Sales/);
  assert.match(await card(pick({ channel: "legal", defaultModel: FAST })).denial(), /not in a Teams channel named "legal"/);
  assert.match(await card(pick({ channel: "deals", teamsTeam: "Sales", defaultModel: "acme/x" })).denial(), /not available/);
  assert.match(await card(pick({ channel: "deals" })).denial(), /name and a model/);
  assert.match(await card(pick({ channel: "deals", teamsTeam: "Sales", defaultModel: null })).denial(), /already uses/);

  process.env.WAKA_BILLING = "1";
  assert.match(await card(pick({ channel: "deals", teamsTeam: "Sales", defaultModel: FAST })).denial(), /Upgrade to Team/);
  process.env.WAKA_BILLING = "0";
  const input = pick({ channel: "#Deals", teamsTeam: "sales", defaultModel: FAST });
  const events = captureProductEvents(t);
  const review = card(input);
  await assert.rejects(review.unapproved, /fresh approval/);
  assert.equal(await review.approve(), "Change the default model of this Teams channel?\nChannel · Sales › deals\nDefault model · Inherit default → Claude Haiku 5.5");
  assert.equal((await review.execute()).channel, "deals");
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", source: "agent", org_id: w.orgId, scope: "channel", setting_class: "channelModel" });
  assert.equal((await db.query.teamsRoom.findFirst({ where: { connectionId: w.connectionId, conversationId: deals } }))?.defaultModel, FAST);

  const stale = card({ ...input, defaultModel: DEEP });
  await stale.approve();
  teams.deals = "closed";
  await assert.rejects(async () => stale.execute(), /not in a Teams channel/, "a rename after the card needs a new approval");
  teams.down = true;
  assert.match(await card(input).denial(), /did not return its channels/);
  assert.equal((await db.query.teamsRoom.findFirst({ where: { connectionId: w.connectionId, conversationId: deals } }))?.defaultModel, FAST);
});

test("an admin changes the Teams access lists in chat, but opening Setall to everyone stays on the web", async t => {
  const { w, admin, staff, card, read, tool } = await chats(t);
  const change = (teamsAccess: "allow" | "block" | null, ...emails: string[]) => ({ action: "set_teams_access", emails, teamsAccess });
  const run = async (input: Record<string, unknown>) => { const review = card(input), text = await review.approve(); await review.execute(); return text; };
  assert.match(await card(change("allow", "ana@example.test"), staff).denial(), /Only a team admin/);
  assert.match(await card(change("allow", "nope")).denial(), /valid email/);
  const events = captureProductEvents(t);
  assert.equal(await run(change("allow", "Ana@example.test", "bo@example.test")), "Change who can use Setall in Teams?\n" +
    "• ana@example.test · Not listed → Allowed\n• bo@example.test · Not listed → Allowed\nFrom now on, only allowed people and admins can use Setall in Teams.");
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", source: "agent", org_id: w.orgId, channel: "teams", policy_kind: "access_list", enabled: true });
  assert.equal(await run(change("block", "bo@example.test")), "Change who can use Setall in Teams?\n• bo@example.test · Allowed → Blocked");
  assert.deepEqual((await read(admin)).access, { everyoneInTheTeam: false, adminsAlwaysAllowed: true, allowed: ["ana@example.test"], blocked: ["bo@example.test"] });
  assert.match(await card(change("allow", "ana@example.test")).denial(), /already have this setting/);
  for (const access of ["block", null] as const) assert.match(await card(change(access, "ana@example.test")).denial(), /opens Setall in Teams to everyone/);

  const stale = card(change(null, "bo@example.test"));
  await stale.approve();
  await saveTeamsAccess(w.admin, { connectionId: w.connectionId, emails: ["cy@example.test"], access: "allow" });
  await assert.rejects(async () => stale.execute(), /changed in the meantime/);
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, w.connectionId));
  assert.match(await card(change("allow", "dee@example.test")).denial(), /not connected/);
  await assert.rejects(tool.execute({ action: "get_teams_settings" }, admin), /not connected/);
});
