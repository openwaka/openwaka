import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { createRequire } from "node:module";
import type { TeamsChannelContext, TeamsChannelState } from "eve/channels/teams";
import { teamsMembership } from "./teams-member";
import { teamsChannelHost } from "./teams-history";
import { clearWorking, createTeamsTypingEvents, privateTeamsIntro, stopTeamsTyping, type TeamsTurnState } from "./teams-feedback";
import { SUPPORT_EMAIL } from "../../lib/support-email";
import { captureEvents } from "../../lib/event-log-fixture";
import { chatAudience } from "./chat-audience";
import { matchesTeamsThread, recentTeamsRoom, teamsHandle } from "./teams-directory";
import { connectorFetch, teamsMessaging } from "./teams-messaging";

after(async () => { await db.$client.end(); });

test("Teams greets only a verified room once and answers exact help without model dispatch", async t => {
  const org = randomUUID(), tenant = randomUUID(), user = randomUUID();
  const email = user + "@example.test";
  const from = { id: "sender", aadObjectId: randomUUID(), userRole: "user", tenantId: tenant, email, userPrincipalName: email };
  const bot = { id: "bot" };
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID(), WAKA_FLAG_TEAMS_CHANNEL: org });
  await db.insert(tables.organization).values({ id: org, name: org, slug: org, replyLanguage: "zh" });
  await db.insert(tables.teamsConnection).values({ teamsTenantId: tenant, organizationId: org });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-notice:" + org));
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + org));
    await db.delete(tables.organization).where(eq(tables.organization.id, org));
    await db.delete(tables.user).where(eq(tables.user.id, user));
  });
  const team = { aadGroupId: randomUUID() };
  t.mock.method(teamsMembership, "channelMembers", async () => [{ tenantId: tenant, aadObjectId: from.aadObjectId, roles: [] }]);
  let external = false;
  let turns = 0;
  const posts: { path: string; text: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/members/sender")) return Response.json(from);
    if (path.endsWith("/pagedmembers")) return Response.json({ members: external ? [from, { ...from, id: "guest", userRole: "guest" }] : [from] });
    posts.push({ path, text: JSON.parse(String(init.body)).text });
    return Response.json({ id: randomUUID() });
  });
  const route = teamsMessaging({ credentials: {
    webhookVerifier: req => !req.headers.has("reject"), tokenProvider: () => "fixture",
  } }).routes[0]!;
  assert.ok(route.transport !== "websocket");
  async function event(room: string, extra: Record<string, unknown> = {}, reject = false) {
    const pending: Promise<unknown>[] = [];
    const activity = {
      type: "conversationUpdate", id: randomUUID(), from, recipient: bot, membersAdded: [bot],
      channelId: "msteams", serviceUrl: "https://smba.trafficmanager.net/emea/",
      conversation: { id: room, conversationType: room === "dm" ? "personal" : "channel", tenantId: tenant },
      channelData: { team, tenant: { id: tenant } }, ...extra,
    };
    await route.handler(new Request("https://example.test/eve/v1/teams", {
      method: "POST", body: JSON.stringify(activity), headers: reject ? { reject: "1" } : {},
    }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      resolveSession: async () => undefined,
      from: () => ({ async send() { turns++; } }),
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
  }
  const share = { membersAdded: [], channelData: { team, tenant: { id: tenant }, eventType: "channelShared", channel: { id: "shared" } } };
  await event("general", share);
  await event("shared");
  assert.equal(posts.length, 0, "a later local-only roster does not erase the shared channel event");
  await event("rejected", {}, true);
  await event("dm");
  await event("someone", { membersAdded: [from] });
  await event("admin", { from: bot });
  const quiet = { channelData: { team, tenant: { id: tenant }, settings: { backgroundInstall: true } } };
  await event("silent", { ...quiet, type: "installationUpdate", action: "add" });
  await event("silent");
  await event("background", quiet);
  external = true;
  await event("guest");
  external = false;
  assert.equal(posts.length, 0);
  await Promise.all([event("room"), event("room")]);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.text, /大家好/);
  assert.match(posts[0]!.path, /room\/activities$/);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, org)), 0);

  await db.insert(tables.user).values({ id: user, name: "Sam", email, emailVerified: true });
  await db.insert(tables.member).values({ id: user, userId: user, role: "member", organizationId: org });
  const mention = { type: "message", text: "<at>Bot</at> HELP", id: "help1",
    attachments: [{ contentType: "text/html", content: "<p>HELP</p>" }],
    entities: [{ type: "mention", mentioned: bot, text: "<at>Bot</at>" }] };
  await event("room", { type: "message", text: "help" });
  await event("room", mention);
  await event("room", mention);
  assert.equal(posts.length, 2);
  assert.match(posts[1]!.text, /私聊/);
  assert.match(posts[1]!.path, /room\/activities\/help1$/);
  for (const [locale, expected, warning] of [
    ["en", /approval cards appear in the conversation/, /AI.*Check important information.*report/],
    ["zh", /审批卡会出现在原会话中/, /AI.*核对重要信息.*举报/],
    ["pt-BR", /aparecem na própria conversa/, /IA.*Confira.*denunciar/],
    ["de", /erscheinen Freigabekarten in der Unterhaltung/, /KI.*Prüfe.*melden/],
  ] as const) {
    await db.update(tables.organization).set({ replyLanguage: locale }).where(eq(tables.organization.id, org));
    const before: number = posts.length;
    await event("room-" + locale);
    await event("dm", { type: "message", text: " help " });
    assert.equal(posts.length, before + 2);
    for (const { text } of posts.slice(before)) {
      assert.match(text, warning);
      assert.ok(text.includes(SUPPORT_EMAIL));
    }
    assert.match(posts.at(-1)!.text, expected);
  }
  assert.equal(turns, 0);
  const [installation] = await db.select({ id: tables.teamsConnection.id }).from(tables.teamsConnection)
    .where(eq(tables.teamsConnection.organizationId, org));
  const intro = (conversationId: string, id = installation!.id) => privateTeamsIntro({
    state: { bot }, teams: { tenantId: tenant, conversationType: "personal", conversationId },
  } as TeamsChannelContext, id);
  assert.equal(await intro("dm"), undefined, "private help already showed the AI notice");
  assert.equal(await intro("another", randomUUID()), undefined, "stale installation");
  const notices = await Promise.all([intro("another"), intro("another")]);
  assert.equal(notices.filter(Boolean).length, 1);
  assert.match(notices.find(Boolean)!, /KI.*Prüfe.*melden/);
  const afterHelp = posts.length;
  await event("dm", { type: "message", text: "help me draft a plan" });
  assert.equal(posts.length, afterHelp, "private help already showed the AI notice");
  await event("dm", { type: "message", text: "help", attachments: [{ contentType: "text/html", name: "brief.html" }] });
  assert.equal(turns, 2);
});

test("Teams typing follows active work, throttles updates and skips scheduled turns", async t => {
  let now = 0, sent = 0;
  t.mock.method(Date, "now", () => now);
  const state = {} as TeamsChannelState;
  const pending: Promise<unknown>[] = [];
  const attributes: Record<string, string> = {};
  const teamsTypingEvents = createTeamsTypingEvents(binding => binding);
  const ctx = {
    session: { turn: { id: "turn" }, auth: { current: { authenticator: "waka-teams", attributes } } },
    channel: { state, thread: { async startTyping() { sent++; throw new Error("unavailable"); } } },
    waitUntil: (work: Promise<unknown>) => pending.push(work),
  } as never;
  teamsTypingEvents["turn.started"]({ data: { turnId: "turn" } } as never, ctx);
  now += 3000;
  teamsTypingEvents["call.requested"]({} as never, ctx);
  assert.equal(sent, 1);
  now += 1000;
  teamsTypingEvents["call.progress"]({} as never, ctx);
  assert.equal(sent, 2);
  stopTeamsTyping(state);
  now += 5000;
  teamsTypingEvents["content.delta"]({} as never, ctx);
  attributes.teamsFollow = "true";
  teamsTypingEvents["turn.started"]({ data: { turnId: "turn" } } as never, ctx);
  delete attributes.teamsFollow;
  attributes.teamsExternalFingerprint = "external";
  teamsTypingEvents["turn.started"]({ data: { turnId: "turn" } } as never, ctx);
  delete attributes.teamsExternalFingerprint;
  attributes.scheduledOccurrenceId = "scheduled";
  teamsTypingEvents["turn.started"]({ data: { turnId: "turn" } } as never, ctx);
  delete attributes.scheduledOccurrenceId;
  attributes.scheduledSegmentId = "segment";
  teamsTypingEvents["turn.started"]({ data: { turnId: "turn" } } as never, ctx);
  await Promise.all(pending);
  assert.equal(sent, 2);
});

test("Teams marks the message being answered until the turn ends, and only a direct request", async () => {
  const calls: string[] = [], statuses: number[] = [];
  const state = {} as TeamsTurnState;
  const teams = { conversationId: "19:room@thread.v2;messageid=1", async request(path: string, _body: unknown, { method }: { method: string }) {
    calls.push(method + " " + path);
    const status = statuses.shift() ?? 200;
    if (status === 500) throw new Error("unavailable");
    return { status };
  } } as never;
  const attributes: Record<string, string> = { teamsMessageId: "17/1" };
  const ctx = {
    session: { turn: { id: "turn" }, auth: { current: { authenticator: "waka-teams", attributes } } },
    channel: { state, teams, thread: { async startTyping() {} } }, waitUntil() {},
  } as never;
  const start = () => createTeamsTypingEvents(binding => binding)["turn.started"]({ data: { turnId: "turn" } } as never, ctx);
  const reaction = "/v3/conversations/19%3Aroom%40thread.v2%3Bmessageid%3D1/activities/17%2F1/reactions/1f440_eyes";
  await start();
  stopTeamsTyping(state);
  assert.deepEqual(calls.splice(0), ["PUT " + reaction]);
  statuses.push(429);
  await clearWorking(teams, state);
  await clearWorking(teams, state);
  assert.deepEqual(calls.splice(0), ["DELETE " + reaction, "DELETE " + reaction], "a rate-limited removal is repeated once it is allowed");

  // Teams may have added it although the request failed, and a turn that never ended leaves one behind.
  statuses.push(500);
  await start();
  attributes.teamsMessageId = "18";
  await start();
  assert.deepEqual(calls.splice(0).map(call => call.replace(/ .*activities/, "")), ["PUT/17%2F1/reactions/1f440_eyes",
    "DELETE/17%2F1/reactions/1f440_eyes", "PUT/18/reactions/1f440_eyes"]);
  await clearWorking(teams, state);
  calls.length = 0;
  // People in an external room see that Waka noticed the request, although nothing else is posted yet.
  attributes.teamsExternalFingerprint = "outside";
  await start();
  assert.deepEqual(calls.splice(0), ["PUT " + reaction.replace("17%2F1", "18")]);
  await clearWorking(teams, state);
  delete attributes.teamsExternalFingerprint;
  calls.length = 0;
  for (const other of ["scheduledOccurrenceId", "scheduledSegmentId", "teamsFollow"]) {
    attributes[other] = "true";
    await start();
    delete attributes[other];
  }
  delete attributes.teamsMessageId;
  await start();
  assert.deepEqual([calls, state.working], [[], undefined]);
});

test("Teams reports failed message delivery only after a rate-limit retry", async t => {
  const events = captureEvents(t);
  const channel = teamsMessaging({ credentials: { tokenProvider: () => "fixture" } });
  const handle = teamsHandle(channel, { serviceUrl: "https://smba.trafficmanager.net/emea/", conversationId: "room" });
  const responses = [429, 200, 429, 503];
  t.mock.method(globalThis, "fetch", async () => {
    const status = responses.shift();
    if (!status) throw new Error("private network details");
    return Response.json({ id: "id", detail: "private" }, { status, headers: { "retry-after": "0" } });
  });
  await handle.sendActivity("private reply");
  assert.equal(events.length, 0);
  await assert.rejects(handle.sendActivity("another reply"));
  await assert.rejects(handle.sendActivity("last reply"));
  assert.deepEqual(events.map(event => event.attributes), [
    { event: "channel.send_failed", platform: "teams", reason: "http_503" },
    { event: "channel.send_failed", platform: "teams", reason: "network" },
  ]);
});

test("Teams emits a single localized progress note for active work and rechecks a rate-limited post", async t => {
  const orgId = randomUUID(), userId = randomUUID(), tenant = randomUUID(), connection = randomUUID();
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  const email = userId + "@example.test";
  const sender = { id: "sender", aadObjectId: randomUUID(), tenantId: tenant, userRole: "user", email, userPrincipalName: email };
  const attrs = { orgId, userId, memberId: userId, teamsConnectionId: connection, teamsTenantId: tenant, teamsUserId: sender.id,
    teamsAadObjectId: sender.aadObjectId, teamsConversationType: "channel", teamsConversationId: "room", teamsReplyToId: "root" };
  t.mock.property(process, "env", { ...process.env, BETTER_AUTH_URL: "https://example.test", WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID() });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Sam", email, emailVerified: true, locale: "zh" });
  await db.insert(tables.member).values({ id: userId, userId, role: "member", organizationId: orgId });
  await db.insert(tables.teamsConnection).values({ id: connection, teamsTenantId: tenant, organizationId: orgId, botId: "bot", serviceUrl });
  await teamsChannelHost({ orgId, connectionId: connection, room: "room" }, { channelData: { team: { aadGroupId: randomUUID() } } });
  t.mock.method(teamsMembership, "channelMembers", async () => [{ tenantId: tenant, aadObjectId: sender.aadObjectId, roles: [] }]);
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });

  const adapter = Reflect.get(teamsMessaging({ credentials: { tokenProvider: () => "fixture" } }), "adapter");
  const state = { ...adapter.state, tenantId: tenant, serviceUrl, conversationId: "room", conversationType: "channel",
    replyToActivityId: "root", bot: { id: "bot" } };
  const hooks = createTeamsTypingEvents(binding => binding);
  const session = { turn: { id: "turn" }, auth: { current: { authenticator: "waka-teams", principalType: "user", principalId: userId, attributes: attrs } } };
  const pending: Promise<unknown>[] = [];
  const ctx = { session, channel: adapter.createAdapterContext({ state }), waitUntil: (task: Promise<unknown>) => pending.push(task) } as never;
  let now = Date.now(), external = false, onRateLimit: (() => void) | undefined;
  let limits = 0, reads = 0;
  const posts: { path: string; text: string }[] = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (pathname.endsWith("/members/sender")) return Response.json(sender);
    if (pathname.endsWith("/pagedmembers")) {
      reads++;
      if (limits > 0) {
        limits--;
        return new Response(null, { status: 429, headers: { "retry-after": "0" } });
      }
    }
    if (pathname.endsWith("/pagedmembers")) return Response.json({ members: external ? [sender, { ...sender, id: "guest", userRole: "guest" }] : [sender] });
    const body = JSON.parse(String(init.body));
    if (body.type === "message") {
      posts.push({ path: pathname, text: body.text });
      if (onRateLimit) {
        onRateLimit();
        onRateLimit = undefined;
        return new Response(null, { status: 429, headers: { "retry-after": "0" } });
      }
    }
    return Response.json({ id: "posted" });
  });
  const verify = () => matchesTeamsThread(orgId, userId, attrs, adapter.createAdapterContext({ state }));
  limits = 1;
  assert.equal(await verify(), true, "a throttled roster read can recover before posting");
  assert.equal(reads, 2);
  limits = 1;
  external = true;
  assert.equal(await verify(), false, "never reuse the previous membership after a 429");
  assert.equal(reads, 4);
  external = false;
  limits = 5;
  assert.equal(await verify(), false, "persistent throttling fails closed");
  assert.equal(reads, 7);
  limits = 1;
  const members = await connectorFetch(serviceUrl + "v3/conversations/room/pagedmembers", { method: "GET" });
  assert.equal(members.status, 200, "admission waits out a rate limit too");
  limits = 0;

  // Memory loads before every model call. Its slots share one check.
  const recent = async () => (await recentTeamsRoom(orgId, userId, attrs))?.destination.scope;
  reads = 0;
  limits = 5;
  assert.deepEqual((await Promise.allSettled([recent(), recent()])).map(({ status }) => status), ["rejected", "rejected"]);
  assert.equal(reads, 3, "simultaneous checks share one lookup and its retries");
  limits = 0;
  await assert.rejects(recent());
  assert.equal(reads, 3, "an unanswered check is not repeated at once");
  now += 20_001;
  assert.equal(await recent(), "channel", "it recovers when Teams answers again");
  assert.equal(reads, 4);
  external = true;
  assert.equal(await recent(), "channel");
  assert.equal(reads, 4, "an answer holds for a minute");
  now += 60_001;
  assert.equal(await recent(), undefined);
  assert.equal(await recent(), undefined);
  assert.equal(reads, 5, "a refusal is shared as well");
  external = false;
  const auth = session.auth as Parameters<typeof chatAudience>[0];
  assert.deepEqual(await chatAudience(auth), { audience: "group", teamAllowed: true }, "a running tool checks again");
  assert.equal(reads, 6);

  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
  const events = captureEvents(t);
  const emit = (type: string, data: unknown, extra = {}) => {
    const context = new ContextContainer();
    context.set(SessionKey, { sessionId: randomUUID(), auth: { current: { ...session.auth.current, attributes: { ...attrs, ...extra } } } });
    return contextStorage.run(context, () => adapter[type]({ type, data }, { ...adapter.createAdapterContext({ state }), view: emptySessionView() }));
  };
  const answer = (extra = {}) => emit("content.completed", { kind: "text", phase: "reply", value: "Private answer" }, extra);
  limits = 5;
  await answer();
  assert.deepEqual(posts.splice(0).map(post => post.text), ["Teams 暂时没有确认这个会话里有谁，所以我没有发出完整的回答。请过一分钟再问我一次。"]);
  limits = 5;
  await answer({ teamsFollow: "true" });
  limits = 0;
  assert.equal(posts.length, 0, "stay silent for people who did not ask");
  external = true;
  await answer();
  external = false;
  const [direct, room] = posts.splice(0);
  assert.match(direct!.path, /\/posted\/activities$/);
  assert.match(direct!.text, /^我无法确认原会话里都有谁[\s\S]*\n\nPrivate answer$/);
  assert.match(room!.path, /\/room\/activities\/root$/);
  assert.match(room!.text, /^我私下回复你了。 \[打开私聊\]/);
  assert.deepEqual(events.map(event => event.attributes.reason), ["verification_unavailable", "verification_unavailable", "destination_unverified"]);
  await answer();
  assert.deepEqual(posts.splice(0).map(post => post.text), ["Private answer"]);

  const start = () => {
    session.turn.id = randomUUID();
    hooks["turn.started"]({ data: { turnId: session.turn.id } } as never, ctx);
  };
  const progress = () => hooks["call.progress"]({ scope: { turnId: session.turn.id } }, ctx);
  const drain = () => Promise.all(pending.splice(0));

  start();
  now += 29_999;
  progress();
  await drain();
  assert.equal(posts.length, 0);
  now++;
  progress();
  progress();
  await drain();
  assert.deepEqual(posts, [{ path: "/emea/v3/conversations/room/activities/root", text: "我还在处理你的请求。发送 !stop 可以停止处理。" }]);
  now += 40_000;
  progress();
  await drain();
  assert.equal(posts.length, 1);
  // The person took a minute to answer a card. That is not time Waka worked.
  start();
  now += 60_000;
  await emit("interaction.settled", { interactionId: randomUUID(), outcome: "accepted" });
  progress();
  now += 29_999;
  progress();
  await drain();
  assert.equal(posts.length, 1);
  now++;
  progress();
  await drain();
  assert.equal(posts.splice(1).length, 1);
  for (const invalidate of [() => { external = true; }, () => stopTeamsTyping(state)]) {
    external = false;
    start();
    now += 30_000;
    onRateLimit = invalidate;
    const before: number = posts.length;
    progress();
    await drain();
    assert.equal(posts.length, before + 1, "the retry rechecks both the audience and the active turn");
  }
  start();
  now += 30_000;
  progress();
  stopTeamsTyping(state);
  await drain();
  assert.equal(posts.length, 3, "settling the turn during validation cancels the pending note");
  await db.delete(tables.member).where(eq(tables.member.id, userId));
  start();
  now += 30_000;
  progress();
  await drain();
  assert.equal(posts.length, 3, "a removed member cannot post progress");
});
