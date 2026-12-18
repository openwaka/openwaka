import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createReminder, db, removeTeamsMemberState, startTeamsBinding, tables, teamsThreadTarget } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import type { TeamsChannelState } from "eve/channels/teams";
import type { ToolContext } from "eve/tools";

import { readAiReadiness, recordAiReadiness } from "../../lib/ai-readiness";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { teamChatApps, teamsConfigured } from "../../lib/chat-apps";
import { disconnectTeamsConnection, teamsConnectionForTenant } from "../../lib/teams-connection";
import teams, { deliverTeamsReply } from "../channels/teams";
import sendFile from "../tools/send_file";
import { chatAudience, requireTeamAudience, teamsNeedsReview, turnChatAudience } from "./chat-audience";
import { memoryGrant } from "./memory-scope";
import { dispatchDueReminders } from "./scheduled-run";
import { sendTeamsFile, stageTeamsLink } from "./teams-external-review";
import { teamsControls } from "./teams-interactions";
import { readTeamsThread, recordTeamsMessage } from "./teams-thread-cache";

const serviceUrl = "https://smba.trafficmanager.net/emea/";
const appId = randomUUID();
const botId = "28:" + appId;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const route = teams.routes.find(entry => entry.method === "POST");
assert.ok(route && route.transport !== "websocket");
const webhook = route.handler;

function jwt(overrides: object = {}) {
  const encode = (item: object) => Buffer.from(JSON.stringify(item)).toString("base64url");
  const header = encode({ alg: "RS256", kid: "test" });
  const claims = encode({ iss: "https://api.botframework.com", aud: appId, serviceurl: serviceUrl,
    exp: Math.floor(Date.now() / 1000) + 60, ...overrides });
  const data = header + "." + claims;
  return data + "." + sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url");
}

type Principal = { authenticator: string; principalId: string; principalType: string; attributes: Record<string, string> };
type Delivery = { address: string; message: unknown; options: { auth: Principal; state: TeamsChannelState; context: string[] } };
type Card = { version: string; actions: { title: string; data: Record<string, unknown> }[]; body: object[] };
type Post = { path: string; body: { text: string; attachments: { content: Card }[] }; id: string };

async function fixture(t: TestContext, bind = true) {
  const orgId = await makeTestOrg();
  const tenantId = randomUUID();
  const memberId = randomUUID();
  const userId = randomUUID();
  const email = userId + "@example.test";
  const dir = await mkdtemp(join(tmpdir(), "teams-test-"));
  t.mock.property(process, "env", { ...process.env, MICROSOFT_APP_ID: appId, MICROSOFT_APP_PASSWORD: randomUUID(),
    MICROSOFT_TENANT_ID: tenantId, WAKA_LOCAL_BLOB_DIR: dir, BETTER_AUTH_URL: "https://waka.example" });
  await db.insert(tables.user).values({ id: userId, name: "Alex", email, emailVerified: true });
  await db.insert(tables.member).values({ id: memberId, userId, organizationId: orgId, role: "admin" });
  if (bind) await db.insert(tables.teamsConnection).values({ organizationId: orgId, teamsTenantId: tenantId, tenantName: "Local", serviceUrl, botId });
  t.after(async () => {
    const members = await db.query.member.findMany({ where: { organizationId: orgId } });
    await disconnectTeamsConnection(orgId);
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId, ...members.map(m => m.userId)]);
    await rm(dir, { recursive: true, force: true });
  });
  const sender = "29:alex";
  const room = "19:room@thread.tacv2";
  const dm = "a:private";
  const me = { id: sender, tenantId, email: email.toUpperCase(), userPrincipalName: email };
  const profiles = new Map<string, object>([[sender, me]]);
  const posts: Post[] = [];
  const deliveries: Delivery[] = [];
  const responses: Delivery[] = [];
  const calls: string[] = [];
  const mock = { roster: [me] as object[], rosterStatus: 200, postStatus: 200, busy: "", dm };
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url);
    calls.push(path);
    if (path.startsWith("https://login.botframework.com/")) return Response.json({ jwks_uri: "https://keys.example/jwks" });
    if (path === "https://keys.example/jwks") return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test" }] });
    if (path.startsWith("https://login.microsoftonline.com/")) return Response.json({ access_token: "local", expires_in: 3600 });
    assert.ok(path.startsWith(serviceUrl), path);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer local");
    if (path.includes("/members")) {
      assert.equal(init?.method, "GET");
      assert.equal(init?.body, undefined);
      if (path.endsWith("/members")) return Response.json(mock.roster, { status: mock.rosterStatus });
      const profile = profiles.get(decodeURIComponent(path.split("/").at(-1)!));
      return Response.json(profile ?? {}, { status: profile ? 200 : 404 });
    }
    const body = JSON.parse(String(init?.body));
    if (path.endsWith("/v3/conversations")) {
      assert.equal(body.tenantId, tenantId);
      assert.equal(body.isGroup, false);
      assert.deepEqual(body.members, [{ id: sender }]);
      assert.equal(body.bot.id, botId);
      return Response.json({ id: mock.dm });
    }
    if (mock.postStatus !== 200) {
      const status = mock.postStatus;
      mock.postStatus = 200;
      return Response.json({}, { status, headers: { "retry-after": "0" } });
    }
    const id = String(posts.length + 1);
    posts.push({ path, body, id });
    return Response.json({ id });
  });
  const personal = { id: dm, tenantId, conversationType: "personal" };
  const channel = { id: room, tenantId, conversationType: "channel" };
  const mention = { conversation: channel, entities: [{ type: "mention", text: "<at>Waka</at>", mentioned: { id: botId } }],
    text: "<at>Waka</at> hello", id: "101" };
  async function post(extra: object = {}, token = jwt()) {
    const pending: Promise<unknown>[] = [];
    const args = {
      waitUntil(promise: Promise<unknown>) { pending.push(promise); },
      from(address: string) {
        return {
          async send(message: unknown, options: Delivery["options"]) { deliveries.push({ address, message, options }); },
          async respond(message: unknown, options: Delivery["options"]) { responses.push({ address, message, options }); },
        };
      },
      async resolveSession() {
        if (mock.busy) return { async *stream() { yield { type: mock.busy, data: { turnId: "t", interactionId: "i" } }; } };
      },
    } as unknown as RouteHandlerArgs<TeamsChannelState>;
    const body = { type: "message", id: randomUUID(), text: "hello", channelId: "msteams", serviceUrl,
      recipient: { id: botId }, from: { id: sender }, conversation: personal, channelData: { tenant: { id: tenantId } }, ...extra };
    const response = await webhook(new Request("https://waka.example/eve/v1/teams", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body),
    }), args);
    await Promise.all(pending);
    return response.status;
  }
  const session = (delivery = deliveries.at(-1)!) => ({ id: delivery.address, auth: { current: delivery.options.auth } });
  return { orgId, userId, tenantId, memberId, posts, deliveries, responses, calls, mock, profiles, post, sender, me, dm, session, room, channel, mention };
}

test("Teams configuration, unconfigured 503, native RS256 verification and service URL binding", async t => {
  const f = await fixture(t);
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", TEAMS_APP_ID: "a", TEAMS_APP_PASSWORD: "b", TEAMS_TENANT_ID: "c" };
  assert.equal(teamsConfigured(env), true);
  assert.deepEqual(teamChatApps(false, env, true), ["teams"]);
  assert.deepEqual(teamChatApps(false, env), []);
  assert.equal(await f.post({}, "invalid"), 401);
  assert.equal(await f.post({}, jwt({ aud: "other" })), 401);
  assert.equal(await f.post({ serviceUrl: "https://evil.example" }), 401);
  delete process.env.MICROSOFT_APP_ID;
  delete process.env.TEAMS_APP_ID;
  assert.equal(await f.post(), 503);
  assert.equal(f.deliveries.length + f.posts.length, 0);
});

test("Teams admin binds only by private message and five failed attempts throttle the sender", async t => {
  const f = await fixture(t, false);
  const events = captureProductEvents(t);
  const { code } = await startTeamsBinding(f.orgId, f.userId);
  f.profiles.set("guest-role", { id: "guest-role", tenantId: f.tenantId, role: "user", userRole: "guest" });
  f.profiles.set("anon-role", { id: "anon-role", tenantId: f.tenantId, role: "user", userRole: "anonymous" });
  await f.post({ from: { id: "guest-role" }, text: code });
  await f.post({ from: { id: "anon-role" }, text: code });
  assert.equal(await teamsConnectionForTenant(f.tenantId), null);
  await f.post({ ...f.mention, text: code });
  assert.equal(await teamsConnectionForTenant(f.tenantId), null);
  await f.post({ text: code });
  assert.equal((await teamsConnectionForTenant(f.tenantId))?.organizationId, f.orgId);
  assert.equal(f.deliveries.length, 0);
  assert.match(f.posts.at(-1)!.body.text, /connected/);
  const event = await events.next();
  assert.equal(event.event, "waka_channel_connected");
  assert.equal(event.properties.channel, "teams");
  assert.equal(event.distinct_id, f.userId);
  for (let i = 0; i < 6; i++) await f.post({ text: code });
  assert.match(f.posts.at(-1)!.body.text, /15 minutes/);
});

test("Teams DMs match verified email, preserve native file parts and reject guests, bots and strangers", async t => {
  const f = await fixture(t);
  await f.post({ attachments: [{ name: "file.txt", contentType: "application/vnd.microsoft.teams.file.download.info",
    content: { downloadUrl: "https://test.sharepoint.com/file", fileType: "txt" } }] });
  const session = f.session();
  assert.equal(session.auth.current.authenticator, "waka-teams");
  assert.equal(session.auth.current.attributes.memberId, f.memberId);
  assert.equal((f.deliveries[0].message as { type: string }[])[1].type, "file");
  assert.equal((await chatAudience(session.auth)).audience, "direct");
  for (const [id, patch] of [["guest", { userPrincipalName: "x#EXT#@example.test" }], ["guest-role", { role: "user", userRole: "guest" }],
    ["anon-role", { role: "user", userRole: "anonymous" }], ["bot", { role: "bot" }], ["external", { tenantId: "other" }]] as const) {
    f.profiles.set(id, { id, tenantId: f.tenantId, ...patch });
    await f.post({ from: { id } });
  }
  await f.post({ from: { id: "missing" } });
  assert.equal(f.deliveries.length, 1);
  f.profiles.set("invited", { ...f.me, id: "invited", userPrincipalName: "guest#EXT#" });
  await f.post({ from: { id: "invited" } });
  assert.equal(f.session().auth.current.attributes.memberId, f.memberId);
  assert.equal((await chatAudience(f.session().auth)).audience, "guest");
});

test("Teams auto-joins only regular members, isolates each member's session and blocks reentry after removal", async t => {
  const f = await fixture(t);
  await f.post(f.mention);
  const id = "29:new";
  f.profiles.set(id, { id, tenantId: f.tenantId, name: "New" });
  await f.post({ ...f.mention, from: { id } });
  assert.notEqual(f.deliveries[0].address, f.deliveries[1].address);
  const { userId, memberId } = f.session().auth.current.attributes;
  const user = await db.query.user.findFirst({ where: { id: userId } });
  assert.match(user!.email, /^[0-9a-f]{64}@teams\.invalid$/);
  assert.equal(user!.emailVerified, false);
  assert.equal((await db.query.member.findFirst({ where: { id: memberId } }))?.role, "member");
  await removeTeamsMemberState(db, f.orgId, memberId);
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  await f.post({ ...f.mention, from: { id } });
  assert.equal(f.deliveries.length, 2);
  await dropTestUsers([userId]);
});

test("Teams member help and a verified bot-added greeting bypass the model", async t => {
  const f = await fixture(t);
  await db.update(tables.organization).set({ replyLanguage: "zh" }).where(eq(tables.organization.id, f.orgId));
  await f.post({ text: "help" });
  await f.post({ type: "conversationUpdate", conversation: f.channel, membersAdded: [{ id: "other" }] });
  await f.post({ type: "conversationUpdate", conversation: { ...f.channel, tenantId: "other" }, membersAdded: [{ id: botId }] });
  assert.equal(await f.post({ type: "conversationUpdate", conversation: f.channel, membersAdded: [{ id: botId }] }, "invalid"), 401);
  await f.post({ type: "conversationUpdate", conversation: f.channel, membersAdded: [{ id: botId }] });
  assert.equal(f.posts.length, 2);
  assert.match(f.posts[0].body.text, /私信/);
  assert.match(f.posts[1].body.text, /大家好/);
  assert.equal(f.deliveries.length, 0);
});

test("Teams roster, turn memoization, fail-closed policy and channel memory are isolated across audience changes", async t => {
  const f = await fixture(t);
  await f.post(f.mention);
  const session = f.session();
  const turn = { id: randomUUID() };
  const reads = f.calls.length;
  const ctx = { session, turn, memo: <T>(_key: unknown, read: () => Promise<T>) => read() };
  for (const result of await Promise.all([turnChatAudience(ctx), turnChatAudience(ctx)])) assert.equal(result.audience, "public");
  assert.equal(f.calls.slice(reads).filter(url => url.endsWith("/members")).length, 1);
  const grant = await memoryGrant("channel", session.auth, new AbortController().signal);
  assert.deepEqual(grant?.scope, [f.orgId, "teams", f.tenantId, f.room]);
  assert.equal(await memoryGrant("personal", session.auth, new AbortController().signal), undefined);
  f.mock.roster.push({ id: "guest", tenantId: f.tenantId, userPrincipalName: "x#ext#" });
  assert.equal((await chatAudience(session.auth)).audience, "guest");
  await assert.rejects(requireTeamAudience(session.auth));
  for (const userRole of ["guest", "anonymous"]) {
    f.mock.roster = [f.me, { id: "visitor", tenantId: f.tenantId, role: "user", userRole }];
    assert.equal((await chatAudience(session.auth)).audience, "guest");
    await assert.rejects(requireTeamAudience(session.auth));
  }
  for (const roster of [[], [{ id: botId, role: "bot" }], [{ id: "missing" }], [{ ...f.me, userPrincipalName: 5 }], [{ ...f.me, userRole: 5 }]]) {
    f.mock.roster = roster;
    assert.equal((await chatAudience(session.auth)).audience, "unknown");
  }
  f.mock.roster = [f.me];
  for (const status of [403, 500]) {
    f.mock.rosterStatus = status;
    const room = await chatAudience(session.auth);
    assert.equal(room.audience, "unknown");
    assert.equal(teamsNeedsReview(room), true);
    assert.equal(await memoryGrant("organization", session.auth, new AbortController().signal), undefined);
  }
});

function lifecycle(delivery: Delivery, auth: { current?: Principal; initiator?: Principal } = { current: delivery.options.auth }) {
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels/teams"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
  const adapter = Reflect.get(teams, "adapter");
  const context = new ContextContainer();
  const view = emptySessionView();
  const session = { id: delivery.address, turn: { id: "turn" }, auth };
  context.set(SessionKey, { sessionId: session.id, ...session });
  const state = { ...structuredClone(adapter.state), ...delivery.options.state };
  const ctx = { ...adapter.createAdapterContext({ session, state }), view };
  return async function emit(type: string, data: object = {}) {
    const event = { type, data: { turnId: "turn", ...data }, scope: { turnId: "turn" } };
    if (type.startsWith("interaction.")) foldLine(view, { facts: [event] }, view.position, { retention: "operational" });
    await contextStorage.run(context, () => adapter[type](event, ctx));
  };
}

test("Teams follows only posted threads for seven days, caps history, suppresses busy sessions and stays quiet on no_reply", async t => {
  const f = await fixture(t);
  const reply = { conversation: f.channel, replyToId: "101", text: "Talking to a teammate" };
  await f.post(reply);
  assert.equal(f.deliveries.length, 0);
  await f.post(f.mention);
  const first = f.deliveries[0];
  const emit = lifecycle(first);
  f.mock.postStatus = 429;
  await emit("content.completed", { kind: "text", phase: "reply", value: "A real answer" });
  assert.equal(f.calls.filter(url => url.endsWith("/activities/101")).length, 2);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].body.text, "A real answer");
  for (const event of ["turn.started", "interaction.opened"]) {
    f.mock.busy = event;
    await f.post(reply);
    assert.equal(f.deliveries.length, 1);
  }
  f.mock.busy = "";
  await f.post(reply);
  const quiet = f.deliveries[1];
  assert.equal(quiet.address, first.address);
  assert.equal(quiet.options.auth.attributes.teamsFollow, "true");
  assert.match(quiet.options.context.join(" "), /no_reply/);
  assert.match(quiet.options.context.join(" "), /A real answer/);
  const follow = lifecycle(quiet);
  await follow("turn.started");
  process.env.WAKA_MODEL = randomUUID();
  await recordAiReadiness("model_unavailable");
  await follow("turn.settled", { outcome: "completed", noReply: true });
  assert.equal((await readAiReadiness()).error, null);
  assert.equal(f.posts.length, 1);
  const connection = (await teamsConnectionForTenant(f.tenantId))!;
  const ref = teamsThreadTarget(quiet.options.auth.attributes.teamsThreadId);
  for (let i = 0; i < 51; i++) await recordTeamsMessage(connection, ref, { id: "m" + i, sender: "A", text: "hi" });
  assert.equal((await readTeamsThread(connection, ref)).messages.length, 50);
  await db.execute(sql`UPDATE chat_state_cache SET value = jsonb_set(value::jsonb, '{followedUntil}', '0')::text
    WHERE key_prefix = 'openwaka:teams-thread' AND starts_with(cache_key, ${f.orgId + ":"})`);
  await f.post(reply);
  assert.equal(f.deliveries.length, 2);
});

test("Teams cross-tenant preview keeps Docs private until one authorized approval, posts files by member link, and supports rejection", async t => {
  const f = await fixture(t);
  f.mock.roster.push({ id: "external", tenantId: randomUUID() });
  await f.post(f.mention);
  const session = f.session();
  const audience = await chatAudience(session.auth);
  assert.equal(audience.audience, "external");
  assert.equal(audience.teamAllowed, false);
  assert.equal(await memoryGrant("channel", session.auth, new AbortController().signal), undefined);
  const [doc] = await db.insert(tables.doc).values({ organizationId: f.orgId, createdByUserId: f.userId, title: "Report" }).returning();
  await stageTeamsLink(session, "turn", { id: doc.id, title: doc.title, url: "https://waka.example/p/" + doc.id });
  await sendTeamsFile(session, "turn", { filename: "report.txt", data: Buffer.from("report") }, "/tmp/waka-scratch");
  assert.equal(f.posts.length, 0);
  await deliverTeamsReply(session, "turn", "This is the entire private draft.");
  assert.equal(f.posts.length, 1);
  assert.ok(f.posts[0].path.includes(encodeURIComponent(f.dm)));
  const card = f.posts[0].body.attachments[0].content;
  assert.equal(card.version, "1.5");
  assert.match(JSON.stringify(card), /entire private draft/);
  assert.match(JSON.stringify(card), /public/);
  assert.match(JSON.stringify(card), /report.txt/);
  assert.deepEqual(card.actions.map(a => a.title), ["Post to channel", "Reject"]);
  const approve = { type: "invoke", name: "adaptiveCard/action", value: { action: { data: card.actions[0].data } } };
  await f.post({ ...approve, from: { id: "wrong" } });
  await f.post({ ...approve, conversation: f.channel });
  assert.equal(f.posts.length, 1);
  assert.equal((await db.query.doc.findFirst({ where: { id: doc.id } }))?.visibility, "team");
  await Promise.all([f.post(approve), f.post(approve)]);
  assert.equal((await db.query.doc.findFirst({ where: { id: doc.id } }))?.visibility, "public");
  assert.equal(f.posts.length, 3);
  assert.ok(f.posts[1].path.includes(encodeURIComponent(f.room)));
  assert.ok(f.posts[1].body.text.includes(doc.id));
  assert.match(JSON.stringify(f.posts[2].body), /Action.OpenUrl/);
  await deliverTeamsReply(session, "turn2", "Discard this");
  const reject = f.posts[3].body.attachments[0].content.actions;
  await f.post({ value: reject[1].data });
  await f.post({ value: reject[0].data });
  assert.equal(f.posts.length, 4);
  await deliverTeamsReply(session, "turn3", "Revalidate this");
  const afterRemoval = f.posts[4].body.attachments[0].content.actions[0];
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await f.post({ value: afterRemoval.data });
  assert.equal(f.posts.length, 5);
});

test("Teams internal group chat posts a member-authenticated download card and never uses file consent", async t => {
  const f = await fixture(t);
  await f.post({ ...f.mention, conversation: { ...f.channel, conversationType: "groupChat" } });
  assert.equal((await chatAudience(f.session().auth)).audience, "group");
  const tool = {
    session: { ...f.session(), turn: { id: "file" } }, abortSignal: new AbortController().signal,
    getSandbox: async () => ({
      run: async () => ({ exitCode: 0, stdout: "/team/workspace/data.csv" }),
      readFile: async () => new Response("a,b").body,
    }),
  } as unknown as ToolContext;
  assert.deepEqual(await sendFile.execute({ path: "data.csv" }, tool), { sent: "data.csv" });
  assert.ok(JSON.stringify(f.posts[0].body).includes("https://waka.example/api/orgs/" + f.orgId + "/files/"));
  assert.match(JSON.stringify(f.posts[0].body), /Action.OpenUrl/);
  assert.doesNotMatch(JSON.stringify(f.posts[0].body), /file.consent/);
  await assert.rejects(sendTeamsFile(f.session(), "file", { filename: "data.csv", data: Buffer.from("a,b") }, "/workspace"));
});

test("Native Teams approval, questions, AIsa budget and batch callbacks return to the requester's session", async t => {
  const f = await fixture(t);
  await f.post(f.mention);
  const emit = lifecycle(f.deliveries[0]);
  const request = { kind: "approval", prompt: "Proceed?", options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] };
  await emit("interaction.opened", { interactionId: "approval", request, subject: { turnId: "turn" } });
  const action = f.posts[0].body.attachments[0].content.actions[0];
  assert.ok(f.posts[0].path.includes(encodeURIComponent(f.dm)));
  await f.post({ value: action.data, from: { id: "someone-else" } });
  assert.equal(f.responses.length, 0);
  await f.post({ value: action.data });
  assert.equal(f.responses[0].address, f.deliveries[0].address);
  assert.deepEqual(f.responses[0].message, [{ interactionId: "approval", optionId: "approve" }]);
  await emit("interaction.settled", { interactionId: "approval", outcome: "accepted" });
  await emit("interaction.opened", { interactionId: "q", request: { kind: "question", prompt: "Which?", allowFreeform: true },
    subject: { turnId: "turn" } });
  const question = f.posts.at(-1)!.body.attachments[0].content.actions[0].data;
  await f.post({ type: "invoke", name: "adaptiveCard/action", value: { action: { data: { ...question, eve_freeform_text: "First" } } } });
  assert.deepEqual(f.responses[1].message, [{ interactionId: "q", text: "First" }]);
  function controls(prompt: string) {
    return teamsControls({ attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: { body: [], actions: [
      { data: { eve_input: { prompt, optionId: "approve", requestId: "budget", kind: "tool-approval" } } },
    ] } }] }, String(action.data.wakaChat)).attachments![0].content as unknown as Card;
  }
  const budget = controls("Optional conversation budget (7 days) · US$2");
  await f.post({ value: budget.actions[1].data });
  assert.equal(f.responses[2].options.auth.attributes.budgetMicros, "2000000");
  const batch = controls("Send 2 emails?\n- A\n- B");
  assert.match(JSON.stringify(batch.body), /isMultiSelect/);
  await f.post({ value: { ...batch.actions[0].data, wakaSelection: "1,3" } });
  assert.equal(f.responses.length, 3);
  await f.post({ value: { ...batch.actions[0].data, wakaSelection: "2" } });
  assert.equal(f.responses[3].options.auth.attributes.batchSelection, "2");
});

test("Scheduled Teams runs recheck the conversation, installation and live recipient before posting", async t => {
  const f = await fixture(t);
  await f.post(f.mention);
  const chat = await db.query.chat.findFirst({ where: { organizationId: f.orgId, platform: "teams" } });
  async function schedule() {
    const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
    const reminder = await createReminder({ organizationId: f.orgId, createdByUserId: f.userId, chatId: chat!.id, title: "Digest",
      instruction: "Post the digest.", visibility: "org", contextMode: "task", timeZone: "UTC",
      schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [reminder.id] });
    assert.equal(jobs.length, 1);
    return jobs[0];
  }
  const job = await schedule();
  assert.equal(job.auth.authenticator, "waka-teams");
  const captured: string[] = [];
  await teams.receive!({ message: job.text, auth: job.auth, target: { serviceUrl, conversationId: f.room } }, {
    from: (address: string) => ({ send: async () => { captured.push(address); } }),
  } as never);
  assert.equal(captured[0], JSON.stringify([f.deliveries[0].address, job.occurrenceId]));
  await deliverTeamsReply({ id: captured[0], auth: { current: job.auth } }, "turn", "Digest");
  assert.equal(f.posts[0].body.text, "Digest");
  const next = await schedule();
  f.mock.rosterStatus = 403;
  await deliverTeamsReply({ id: "other", auth: { current: next.auth } }, "turn", "Do not post");
  assert.equal(f.posts.length, 1);
  assert.equal((await db.query.message.findFirst({ where: { id: (next.auth.attributes as Record<string, string>).scheduledSegmentId } }))?.status, "failed");
  await disconnectTeamsConnection(f.orgId);
  assert.equal(await teamsConnectionForTenant(f.tenantId), null);
  await assert.rejects(requireTeamAudience(f.session().auth));
});

test("Teams refusal cooldown is atomic and scoped to the thread, and regular Teams-related prose still reaches Eve", async t => {
  const f = await fixture(t);
  const guest = { ...f.mention, from: { id: "guest" } };
  f.profiles.set("guest", { id: "guest", tenantId: f.tenantId, userPrincipalName: "guest#EXT#" });
  await Promise.all([f.post(guest), f.post(guest)]);
  assert.equal(f.posts.length, 1);
  await f.post({ ...guest, id: "second" });
  assert.equal(f.posts.length, 2);
  assert.equal(f.deliveries.length, 0);
  await f.post({ text: "Compare Teams-based workflows" });
  assert.equal(f.deliveries.length, 1);
});

test("Teams honors conversation roots, previews through audience changes, and expires approvals after 24 hours", async t => {
  const f = await fixture(t);
  f.mock.roster.push({ id: "external", tenantId: randomUUID() });
  const channelData = { tenant: { id: f.tenantId }, channel: { id: "other" } };
  await f.post({ ...f.mention, channelData, conversation: { ...f.channel, id: f.room + ";messageid=123" } });
  const attrs = f.session().auth.current.attributes;
  assert.equal(attrs.teamsConversationId, f.room);
  assert.equal(attrs.teamsReplyToId, "123");
  f.mock.roster = [f.me];
  await deliverTeamsReply(f.session(), "turn", "Keep this private");
  assert.equal(f.posts.length, 1);
  assert.ok(f.posts[0].path.includes(encodeURIComponent(f.dm)));
  const action = f.posts[0].body.attachments[0].content.actions[0];
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() - interval '1 minute'
    WHERE key_prefix = 'openwaka:teams-review' AND starts_with(cache_key, ${f.orgId + ":"})`);
  await f.post({ value: action.data });
  assert.equal(f.posts.length, 1);
});

test("Teams external policy separates automatic replies from scheduled previews and fails closed when disabled", async t => {
  const f = await fixture(t);
  f.mock.roster.push({ id: "external", tenantId: randomUUID() });
  await db.insert(tables.teamsChannelPolicy).values({ organizationId: f.orgId, teamsTenantId: f.tenantId,
    teamsConversationId: f.room, replyMode: "auto", scheduledMode: "preview" });
  await f.post(f.mention);
  const session = f.session();
  const audience = await chatAudience(session.auth);
  assert.equal(audience.teamAllowed, true);
  assert.equal(teamsNeedsReview(audience), false);
  assert.equal(teamsNeedsReview(audience, true), true);
  f.mock.postStatus = 503;
  await deliverTeamsReply(session, "turn", "Post once");
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].body.text, "Post once");
  assert.equal(f.calls.filter(url => url.endsWith("/activities/101")).length, 2);
  await db.update(tables.teamsConnection).set({ allowExternalChannels: false }).where(eq(tables.teamsConnection.organizationId, f.orgId));
  await assert.rejects(requireTeamAudience(session.auth));
  await f.post(f.mention);
  assert.equal(f.deliveries.length, 1);
});

test("Teams failure and exhausted-credit notices only reach the requester", async t => {
  const f = await fixture(t);
  await f.post(f.mention);
  const delivery = f.deliveries[0];
  const emit = lifecycle(delivery);
  await emit("turn.settled", { outcome: "failed", error: { code: "failed", message: "failed" } });
  assert.match(f.posts[0].body.text, /try again/i);
  process.env.WAKA_BILLING = "1";
  await emit("turn.settled", { outcome: "cancelled" });
  assert.match(f.posts[1].body.text, /credits/i);
  const initiatorEnded = lifecycle(delivery, { initiator: delivery.options.auth });
  await initiatorEnded("session.ended", { outcome: "failed", error: { code: "failed", message: "failed" } });
  assert.equal(f.posts.length, 3);
  assert.match(f.posts[2].body.text, /could not recover/i);
  const scheduledEnded = lifecycle(delivery, {
    initiator: { ...delivery.options.auth, attributes: { ...delivery.options.auth.attributes, scheduledOccurrenceId: "occ-1" } },
  });
  await scheduledEnded("session.ended", { outcome: "failed", error: { code: "failed", message: "failed" } });
  const followEnded = lifecycle(delivery, {
    initiator: { ...delivery.options.auth, attributes: { ...delivery.options.auth.attributes, teamsFollow: "true" } },
  });
  await followEnded("session.ended", { outcome: "failed", error: { code: "failed", message: "failed" } });
  assert.equal(f.posts.length, 3);
  assert.ok(f.posts.every(post => post.path.includes(encodeURIComponent(f.dm))));
});
