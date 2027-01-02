import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { sessions } from "eve/server";
import { emptySessionView, foldEvents, type InteractionRequest } from "eve/events";
import { teamsExternalFingerprint as externalFingerprint, teamsMembership } from "./teams-member";
import { teamsChannelHost } from "./teams-history";
import { approveAisaBatch, conversationKey, pinTier } from "./aisa-budget";
import { budgetOffer } from "../../lib/aisa-choices";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { connectLinkUrl, type ConnectLink } from "../../lib/connect-link";
import { alwaysOffer } from "@waka/protocol/connector-always-approve";
import { approveConnectorTarget, heldForDetails, rememberConnectorTarget } from "../../lib/connector-approval-target";
import { singlePrompt } from "./connector-approval-copy";
import { approvalCard, settledCard } from "./teams-approval-card";
import { verifiedTeamsConversation } from "./teams-directory";
import { voiceFixture } from "./voice-note-fixture";
import { teamsInteractionEvents } from "./teams-interactions";
import { teamsMessaging } from "./teams-messaging";
import { checkWaitingApprovals } from "./waiting-approvals";
import { clearWaitingApprovals, listWaitingApprovals } from "../../lib/waiting-approvals";

after(async () => { await db.$client.end(); });

const options = [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }];

async function fixture(t: TestContext) {
  const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID(), tenant = randomUUID();
  const botId = "bot", dm = "direct", teamsUserId = randomUUID(), aad = randomUUID();
  const connectionId = randomUUID(), address = randomUUID(), sessionId = randomUUID();
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  const email = userId + "@example.test";
  const from = { id: teamsUserId, aadObjectId: aad, tenantId: tenant, userRole: "user", email, userPrincipalName: email };
  const id = { orgId, userId, memberId, teamsConnectionId: connectionId, teamsTenantId: tenant, teamsUserId,
    teamsAadObjectId: aad, teamsAddress: address, teamsConversationId: "room", teamsConversationType: "channel", teamsReplyToId: "root" };
  const auth = { principalId: userId, authenticator: "waka-teams", principalType: "user", attributes: id };
  t.mock.property(process, "env", {
    ...process.env, WAKA_FLAG_TEAMS_CHANNEL: orgId, BETTER_AUTH_URL: "https://example.test",
    TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(), CHANNEL_SECRET_KEY: randomUUID(),
  });
  await db.insert(tables.user).values({ id: userId, email, emailVerified: true, name: "Planner", locale: "zh" });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenant, botId, serviceUrl });
  const opened = new Map<string, InteractionRequest>();
  const responses: Array<{ auth: typeof auth & { attributes: Record<string, string> }; idempotencyKey: string }> = [];
  const session = {
    id: sessionId, auth: { current: auth },
    async *stream() {
      for (const [interactionId, request] of opened) yield { type: "interaction.opened", data: { interactionId, request } };
    },
    async respond(_answers: unknown, opts: typeof responses[number]) { responses.push(opts); },
  };
  const posts: { path: string; body: string }[] = [];
  const paths: string[] = [];
  const hints: unknown[] = [];
  const roster = [from];
  await teamsChannelHost({ orgId, connectionId, room: "room" }, { channelData: { team: { aadGroupId: randomUUID() } } });
  t.mock.method(teamsMembership, "channelMembers", async () => roster.map(person =>
    ({ tenantId: tenant, aadObjectId: person.aadObjectId, roles: person.userRole === "guest" ? ["guest"] : [] })));
  let available = true, failing = 0, failingRoom = 0;
  const limits = new Map<string, () => void>();
  const channel = teamsMessaging({ credentials: {
    webhookVerifier: request => request.headers.get("x-fixture-replacement") ?? true,
    tokenProvider: () => "fixture",
  } });
  const adapter = Reflect.get(channel, "adapter");
  const state = { ...adapter.state, bot: { id: botId }, tenantId: tenant, serviceUrl,
    conversationId: "room", conversationType: "channel", replyToActivityId: "root" };
  const ctx = { session, channel: adapter.createAdapterContext({ state }) };
  async function open(interactionId: string, card: InteractionRequest, subject?: object) {
    opened.set(interactionId, card);
    await teamsInteractionEvents["interaction.opened"]({ data: { interactionId, request: card, subject } } as never, ctx as never);
  }
  async function settle(interactionId: string, response?: object) {
    opened.delete(interactionId);
    await teamsInteractionEvents["interaction.settled"]({ data: { interactionId, outcome: "accepted", response } } as never, ctx as never);
  }
  t.after(async () => {
    for (const key of opened.keys()) await settle(key);
    for (const kind of ["history", "draft"]) await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, `openwaka:teams-${kind}:${orgId}`));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (new URL(url).hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (String(url).endsWith("/attachments/clip/views/original")) return new Response(Buffer.from("recording"));
    paths.push(new URL(url).pathname);
    const path = new URL(url).pathname.replace(/^\/(emea|amer)/, "");
    if (path.endsWith("/members/" + teamsUserId)) return Response.json(from);
    const other = roster.find(person => path.endsWith("/members/" + person.id));
    if (path.includes("/members/")) return other ? Response.json(other) : new Response(null, { status: 404 });
    if (path.endsWith("/members")) return Response.json(roster);
    if (path.endsWith("/pagedmembers")) return Response.json({ members: roster });
    if (path === "/v3/conversations") return Response.json({ id: dm }, { status: available ? 200 : 403 });
    const body = String(init.body);
    const target = /^\/v3\/conversations\/room(%3B[^/]*)?\//.test(path) ? "room" : "private";
    if (target === "room") hints.push(JSON.parse(body));
    else posts.push({ path, body });
    if (target === "private" ? failing > 0 && failing-- <= 2 : failingRoom > 0 && failingRoom--) return new Response(null, { status: 502 });
    const limit = limits.get(target);
    if (limit) {
      limits.delete(target);
      limit();
      return new Response(null, { status: 429, headers: { "retry-after": "0" } });
    }
    return Response.json({ id: target === "room" ? "room-" + hints.length : "message-" + posts.length });
  });
  const route = channel.routes[0]!;
  assert.ok(route.transport !== "websocket");
  async function incoming(fields: Record<string, unknown>, replacement?: string) {
    const pending: Promise<unknown>[] = [];
    let delivery: { auth: typeof auth; message: unknown; metadata?: Record<string, boolean> } | undefined;
    const content = { id: randomUUID(), channelId: "msteams", type: "message", text: "hi", serviceUrl,
      conversation: { id: dm, conversationType: "personal", tenantId: tenant }, from, recipient: { id: botId },
      channelData: { tenant: { id: tenant } }, ...fields };
    await route.handler(new Request("https://example.test/eve/v1/teams", { method: "POST", headers: replacement ? { "x-fixture-replacement": replacement } : {}, body: JSON.stringify(content) }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      from: () => ({ async send(_message: unknown, options: { auth: typeof auth }) { delivery = { ...options, message: _message }; } }),
      resolveSession: async (key: string) => key === address ? session : undefined,
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
    return delivery;
  }
  const card = (index = 0) => JSON.parse(posts[index]!.body).attachments[0].content;
  const roomCard = (index = 0) => (hints[index] as { attachments: { content: { body: object[]; actions: { title: string; data: { choice: string } }[] } }[] }).attachments[0]!.content;
  return { id, dm, botId, adapter, state, ctx, paths, session, from, posts, hints, open, card, roomCard, settle, incoming, responses, limits, roster,
    refuseDm(refused = true) { available = !refused; },
    /** Sends part of the turn's answer. */
    async answer(value: string) {
      const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
      const { ContextContainer, contextStorage } = requireEve("#context/container.js");
      const { SessionKey } = requireEve("#context/keys.js");
      const context = new ContextContainer();
      context.set(SessionKey, { sessionId, auth: { current: auth } });
      await contextStorage.run(context, () => adapter["content.completed"]({ type: "content.completed", scope: { turnId: "turn" },
        data: { kind: "text", phase: "reply", value } }, { ...ctx.channel, view: emptySessionView() }));
    },
    /** The conversation the request comes from, instead of the thread `root` in the channel `room`. */
    place(type: "channel" | "groupChat" | "personal", conversationId = type === "personal" ? dm : "room") {
      const anchor = type === "personal" ? null : "root";
      Object.assign(id, { teamsConversationType: type, teamsConversationId: conversationId, teamsReplyToId: anchor ?? "" });
      Object.assign(state, { conversationType: type, conversationId, replyToActivityId: anchor });
      ctx.channel = adapter.createAdapterContext({ state });
    },
    /** A room cannot say whose approval it needs, so the card stays private. */
    async nameless() { await db.update(tables.user).set({ name: " " }).where(eq(tables.user.id, userId)); },
    addColleague() {
      const colleague = { ...from, id: randomUUID(), aadObjectId: randomUUID(), email: randomUUID() + "@example.test" };
      roster.push(colleague);
      return colleague;
    },
    /** Turns the room into an external one and returns what identifies the people in it. */
    async addGuest() {
      roster.push({ ...from, id: randomUUID(), aadObjectId: randomUUID(), userRole: "guest" });
      const fingerprint = await externalFingerprint(ctx.channel.teams, "room", tenant, botId, { id: teamsUserId, aadObjectId: aad }, connectionId, orgId, userId);
      assert.ok(fingerprint);
      return fingerprint;
    },
    /** Two posts to the private chat fail, the next ones or those `after` some more: a card, then the note that asks for a message. */
    failDirect(after = 0) { failing = 2 + after; },
    /** The next post to the room fails. */
    failRoom() { failingRoom = 1; } };
}

test("an existing channel session replies and opens its cards using the new activity endpoint", async t => {
  const f = await fixture(t);
  const rotated = "https://smba.trafficmanager.net/amer/";
  const delivery = await f.incoming({ serviceUrl: rotated, conversation: { id: "room", conversationType: "channel",
    tenantId: f.id.teamsTenantId }, replyToId: "root", text: "<at>Bot</at> hello",
    entities: [{ type: "mention", mentioned: { id: f.botId }, text: "<at>Bot</at>" }] });
  assert.ok(delivery);
  assert.equal(Reflect.get(delivery.auth.attributes, "teamsServiceUrl"), rotated);
  const messageId = Reflect.get(delivery.auth.attributes, "teamsMessageId");
  assert.equal(typeof messageId, "string");
  // A concurrent conversation in the same tenant still uses the old region.
  await db.update(tables.teamsConnection).set({ serviceUrl: f.state.serviceUrl })
    .where(eq(tables.teamsConnection.id, f.id.teamsConnectionId));
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
  const context = new ContextContainer();
  context.set(SessionKey, { sessionId: f.session.id, auth: { current: delivery.auth } });
  const ctx = { ...f.ctx.channel, view: emptySessionView() };
  f.paths.length = 0;
  const reaction = "/amer/v3/conversations/room/activities/" + messageId + "/reactions/1f440_eyes";
  await contextStorage.run(context, async () => {
    await f.adapter["turn.started"]({ type: "turn.started", data: { turnId: "turn" } }, ctx);
    assert.equal(f.paths.filter(path => path === reaction).length, 1);
    await f.adapter["content.completed"]({ type: "content.completed", data: { kind: "text", phase: "reply", value: "Reply" } }, ctx);
    await f.adapter["interaction.opened"]({ type: "interaction.opened", data: { interactionId: "rotated",
      request: { kind: "approval", prompt: "Send?", options } } }, ctx);
    await f.adapter["interaction.settled"]({ type: "interaction.settled", data: { interactionId: "rotated", outcome: "declined" } }, ctx);
    await f.adapter["interaction.opened"]({ type: "interaction.opened", data: { interactionId: "private",
      request: { kind: "question", prompt: "Which one?", options } } }, ctx);
    await f.adapter["interaction.settled"]({ type: "interaction.settled", data: { interactionId: "private", outcome: "answered" } }, ctx);
    await f.adapter["turn.settled"]({ type: "turn.settled", data: { turnId: "turn", outcome: "completed" } }, ctx);
    assert.equal(f.paths.filter(path => path === reaction).length, 2, "added when the turn starts, removed when it ends");
  });
  assert.ok(f.paths.includes("/amer/v3/conversations/room/activities/root"));
  assert.ok(f.paths.some(path => /^\/amer\/v3\/conversations\/room\/activities\/room-\d+$/.test(path)), "the approval is updated in the room");
  assert.ok(f.paths.includes("/amer/v3/conversations/direct/activities"));
  assert.ok(f.paths.includes("/amer/v3/conversations/direct/activities/message-1"));
  assert.ok(f.paths.every(path => path.startsWith("/amer/")), f.paths.join(", "));
  assert.equal(f.state.serviceUrl, "https://smba.trafficmanager.net/emea/");
});

test("out of credits: Teams names who can help, and never links to Billing or asks for payment", async t => {
  const f = await fixture(t);
  process.env.WAKA_BILLING = "1";
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
  async function stopped(attributes: Record<string, string> = {}) {
    f.posts.length = f.hints.length = 0;
    const current = { ...f.session.auth.current, attributes: { ...f.id, ...attributes } };
    const context = new ContextContainer();
    context.set(SessionKey, { sessionId: f.session.id, auth: { current } });
    const personal = attributes.teamsConversationType === "personal";
    const state = personal ? { ...f.state, conversationId: f.dm, conversationType: "personal", replyToActivityId: null } : f.state;
    const ctx = { ...f.adapter.createAdapterContext({ state }), view: emptySessionView() };
    await contextStorage.run(context, () => f.adapter["turn.settled"](
      { type: "turn.settled", data: { turnId: "turn", outcome: "cancelled" } }, ctx));
    return { room: f.hints as { text: string }[], direct: f.posts.map(post => ({ path: post.path, ...JSON.parse(post.body) })) };
  }
  const direct = { teamsConversationType: "personal", teamsConversationId: f.dm, teamsReplyToId: "" };
  const member = "你的团队积分已用完。请联系团队管理员。";

  let { room, direct: sent } = await stopped();
  assert.deepEqual([room.map(post => post.text), sent.length], [[member], 0]);
  ({ room, direct: sent } = await stopped(direct));
  assert.deepEqual([room.length, sent.map(post => post.text)], [0, [member]]);

  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.id.memberId));
  const admin = "你的团队积分已用完。你可以在 Setall 网页控制台管理积分。";
  ({ room, direct: sent } = await stopped());
  assert.deepEqual([room.map(post => post.text), sent.length], [[admin], 0]);
  ({ room, direct: sent } = await stopped(direct));
  assert.deepEqual([room.length, sent.map(post => post.text)], [0, [admin]]);
  assert.equal(sent[0].path, "/v3/conversations/direct/activities");

  assert.deepEqual(await stopped({ teamsFollow: "true" }), { room: [], direct: [] });
  // Outsiders read an external room. It only learns that Waka answered privately, even after its people changed.
  ({ room, direct: sent } = await stopped({ teamsExternalFingerprint: "outside" }));
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, new RegExp(`^\\[查看原会话\\]\\(https://teams\\.microsoft\\.com/[^)]+\\)\\n\\n${admin}$`));
  assert.equal(room.length, 1);
  assert.match(room[0]!.text, /^我私下回复你了。 \[打开私聊\]/);
});

test("Teams stops verifying a conversation when the team disables the pilot", async t => {
  const f = await fixture(t);
  const verify = () => verifiedTeamsConversation(f.id.orgId, f.id.userId, f.id, new AbortController().signal);
  assert.equal((await verify())?.room, "room");
  process.env.WAKA_FLAG_TEAMS_CHANNEL = "off";
  assert.equal(await verify(), undefined);
});

test("Teams drops a pending card and its hint if the team disables delivery during a private 429", async t => {
  const f = await fixture(t);
  f.limits.set("private", () => { process.env.WAKA_FLAG_TEAMS_CHANNEL = "off"; });
  await f.open("disabled", { kind: "question", prompt: "Send email?", options });
  assert.equal(f.posts.length, 1);
  assert.equal(f.hints.length, 0);
  process.env.WAKA_FLAG_TEAMS_CHANNEL = f.id.orgId;
  await f.incoming({});
  assert.equal(f.posts.length, 1);
});

test("a private card from a shared room leaves one note there, and a room that changed gets none", async t => {
  const f = await fixture(t);
  const request = { kind: "question", prompt: "发送报价邮件？", options } as const;
  await f.open("first", request);
  await f.open("second", request);
  assert.equal(f.posts.length, 2);
  assert.equal(f.hints.length, 1, "one note covers the turn");
  const { textFormat, text } = f.hints[0] as { textFormat: string; text: string };
  assert.equal(textFormat, "markdown");
  const card = `https://teams.microsoft.com/l/message/${encodeURIComponent(`19:${f.from.aadObjectId}_${f.botId}@unq.gbl.spaces`)}/message-1?`;
  assert.ok(text.startsWith("我把一张卡片发到了和你的私聊里，请在那里处理。 [打开卡片](" + card), text);
  assert.doesNotMatch(text, /报价/);
  delete f.state.noted;
  f.roster.push({ ...f.from, id: randomUUID(), userRole: "guest" });
  await f.open("guest", request);
  assert.equal(f.hints.length, 1);

  Object.assign(f.id, { teamsConversationId: f.dm, teamsConversationType: "personal", teamsReplyToId: "" });
  await f.open("private", request);
  assert.equal(f.posts.length, 4, "a private chat shows only the card");
  assert.equal(f.hints.length, 1);
});

test("when a room may no longer have the answer, the person who asked gets it in private and the room only learns that", async t => {
  const f = await fixture(t);
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
  const context = new ContextContainer();
  context.set(SessionKey, { sessionId: f.session.id, auth: f.session.auth });
  const answer = (value = "Secret total: 42") => contextStorage.run(context, () => f.adapter["content.completed"](
    { type: "content.completed", data: { kind: "text", phase: "reply", value } }, { ...f.ctx.channel, view: emptySessionView() }));
  const notes = () => f.posts.map(post => JSON.parse(post.body).text);
  const guest = { ...f.from, id: randomUUID(), userRole: "guest" };
  f.roster.push(guest);
  await answer();
  await answer("Second part");
  const [first, second] = notes();
  assert.match(first, /^我无法确认原会话里都有谁，所以在这里回答你。\n\n\[查看原会话\]\(https:\/\/teams\.microsoft\.com\/l\/message\/room\/root\?[^)]+\)\n\nSecret total: 42$/);
  assert.equal(second, "Second part");
  assert.equal(f.posts[0]!.path, "/v3/conversations/direct/activities");
  assert.equal(f.hints.length, 1, "one line covers both parts");
  assert.match((f.hints[0] as { text: string }).text, /^我私下回复你了。 \[打开私聊\]\(https:/);
  assert.doesNotMatch(JSON.stringify(f.hints), /Secret|Second part|确认/);

  delete f.state.noted;
  Object.assign(f.id, { teamsFollow: "true" });
  await answer();
  delete (f.id as Record<string, unknown>).teamsFollow;
  // The person may no longer use Waka in Teams: an access list, then no membership at all.
  await db.insert(tables.teamsAccessEntry).values({ connectionId: f.id.teamsConnectionId, email: f.from.email, access: "block" });
  await answer();
  await db.delete(tables.teamsAccessEntry).where(eq(tables.teamsAccessEntry.connectionId, f.id.teamsConnectionId));
  await db.delete(tables.member).where(eq(tables.member.id, f.id.memberId));
  await answer();
  assert.deepEqual([f.posts.length, f.hints.length], [2, 1], "nobody waits after an unmentioned message, and someone without access gets nothing");
});

test("an external room learns once that a card or a failure went to the private chat, and nothing else", async t => {
  const f = await fixture(t);
  process.env.WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS = f.id.orgId;
  Object.assign(f.id, { teamsExternalFingerprint: await f.addGuest() });
  const request = { kind: "approval", prompt: "发送报价邮件？", options } as const;
  await f.open("first", request);
  await f.open("second", request);
  assert.equal(f.posts.length, 2);
  const text = () => f.hints.map(hint => (hint as { text: string }).text);
  assert.equal(f.hints.length, 1);
  assert.match(text()[0]!, /^我私下回复你了。 \[打开私聊\]\(https:\/\/teams\.microsoft\.com\/l\/chat\//);
  assert.doesNotMatch(text()[0]!, /卡片|批准|报价/);

  delete f.state.noted;
  f.refuseDm();
  await f.open("blocked", request);
  assert.equal(f.hints.length, 2);
  assert.match(text()[1]!, /^我有一条私下的回复给你。/);
  assert.doesNotMatch(text()[1]!, /卡片|批准|报价/);

  delete f.state.noted;
  f.roster.pop();
  await f.open("changed", request);
  assert.equal(f.hints.length, 2, "nothing is posted once the audience is not the one that was admitted");
});

test("an internal room keeps the sign-in card for a team account when only the requester can finish it", async t => {
  const f = await fixture(t);
  // Teams addresses a channel thread like this. Eve posts to that address and updates the message under the channel alone.
  f.state.conversationId = f.id.teamsConversationId = "room;messageid=root";
  f.ctx.channel = f.adapter.createAdapterContext({ state: f.state });
  const link = (extra: Partial<ConnectLink> = {}) => connectLinkUrl({ orgId: f.id.orgId, userId: f.id.userId, memberId: f.id.memberId,
    callbackUrl: "https://example.test/callback", scope: "team", service: "linear", expiresAt: Date.now() + 60_000, ...extra })!;
  const open = (id: string, url: string) => f.open(id, { kind: "sign-in", prompt: "Sign in", signIn: { url, instructions: "Open the link." } } as never);
  const url = link();
  await open("team", url);
  assert.equal(f.posts.length, 0);
  assert.equal(f.hints.length, 1, "the card itself is the answer, so no note points elsewhere");
  const [card] = f.hints as { attachments: { content: { body: unknown; actions: unknown } }[] }[];
  assert.deepEqual(texts(card!.attachments[0]!.content.body), ["这张卡片只供 Planner 使用。", "Open the link."]);
  assert.deepEqual(card!.attachments[0]!.content.actions, [{ type: "Action.OpenUrl", title: "连接账号", url }]);
  await f.settle("team");
  assert.equal((f.hints[1] as { text: string }).text, "账号已连接", "the link leaves the room once it was used");
  assert.ok(f.paths.some(path => path.endsWith("/v3/conversations/room%3Bmessageid%3Droot/activities/root")));
  assert.ok(f.paths.at(-1)!.endsWith("/v3/conversations/room/activities/room-1"));

  // These links do not always check who opens them, so the room only learns where the card is.
  const cases: [string, string, () => Promise<unknown>][] = [
    ["personal", link({ scope: "personal" }), async () => {}],
    ["choose", link({ chooseScope: true }), async () => {}],
    ["Teams only", link(), () => db.update(tables.user).set({ email: randomUUID() + "@teams.invalid" }).where(eq(tables.user.id, f.id.userId))],
  ];
  const { email } = f.from;
  for (const [name, target, prepare] of cases) {
    delete f.state.noted;
    f.posts.length = f.hints.length = 0;
    await prepare();
    if (name === "Teams only") await db.insert(tables.account).values({ id: randomUUID(), userId: f.id.userId, providerId: "microsoft",
      accountId: (f.id.teamsTenantId + ":" + f.id.teamsAadObjectId).toLowerCase() });
    await open(name, target);
    assert.equal(f.card().actions[0].url, target, name);
    assert.equal(f.hints.length, 1, name);
    assert.match((f.hints[0] as { text: string }).text, /^需要你先登录账号，请在和我的私聊里打开登录卡片。 \[打开卡片\]/, name);
    assert.ok(!JSON.stringify(f.hints).includes("/connect/"), name);
  }
  await db.update(tables.user).set({ email }).where(eq(tables.user.id, f.id.userId));

  // A guest who joined after the request must not see even this link.
  f.posts.length = f.hints.length = 0;
  f.roster.push({ ...f.from, id: randomUUID(), userRole: "guest" });
  await open("guest", link());
  assert.deepEqual([f.posts.length, f.hints.length], [1, 0]);
});

test("a sign-in card the room can no longer have goes to the private chat instead", async t => {
  const changes: [string, (f: Awaited<ReturnType<typeof fixture>>) => unknown][] = [
    ["a guest joined", f => f.roster.push({ ...f.from, id: randomUUID(), userRole: "guest" })],
    ["the member list cannot be read", f => { f.roster.length = 0; }],
  ];
  for (const [name, change] of changes) await t.test(name, async sub => {
    const f = await fixture(sub);
    const url = connectLinkUrl({ orgId: f.id.orgId, userId: f.id.userId, memberId: f.id.memberId,
      callbackUrl: "https://example.test/callback", scope: "team", service: "linear", expiresAt: Date.now() + 60_000 })!;
    f.limits.set("room", () => { change(f); });
    await f.open("team", { kind: "sign-in", prompt: "Sign in", signIn: { url } } as never);
    assert.equal(f.hints.length, 1, "Teams refused the only post to the room");
    assert.equal(f.posts.length, 1);
    assert.equal(f.posts[0]!.path, "/v3/conversations/direct/activities");
    assert.equal(f.card().actions[0].url, url);
    await f.settle("team");
    assert.equal(f.posts[1]!.path, "/v3/conversations/direct/activities/message-1", "the private card is the one on record");
  });
});

test("an external room hears again only when something later in the turn could not be delivered", async t => {
  const f = await fixture(t);
  process.env.WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS = f.id.orgId;
  Object.assign(f.id, { teamsExternalFingerprint: await f.addGuest() });
  const request = { kind: "approval", prompt: "发送报价邮件？", options } as const;
  const expected = [/^我私下回复你了。 \[打开私聊\]/, /^我有一条私下的回复给你。/];
  const check = (name: string) => {
    assert.equal(f.hints.length, 2, name);
    for (const [index, line] of expected.entries()) assert.match((f.hints[index] as { text: string }).text, line, name);
  };
  await f.open("delivered", request);
  f.refuseDm();
  for (const id of ["refused", "refused again"]) await f.open(id, request);
  f.refuseDm(false);
  await f.open("delivered later", request);
  check("cards");

  delete f.state.noted;
  f.hints.length = 0;
  await f.open("before a draft", request);
  f.refuseDm();
  await f.answer("Secret draft");
  check("draft");
  assert.doesNotMatch(JSON.stringify(f.hints), /Secret|草稿/);
});

test("when the private chat does not take a withheld answer, the room asks the person once to ask again there", async t => {
  const f = await fixture(t);
  await f.addGuest();
  const line = /^请打开和我的私聊，在那里再问我一次。 \[打开私聊\]\(https:\/\/teams\.microsoft\.com\/l\/chat\//;
  const room = () => f.hints.map(hint => (hint as { text: string }).text);
  f.refuseDm();
  await f.answer("Secret total");
  await f.answer("Second part");
  assert.deepEqual([f.posts.length, f.hints.length], [0, 1]);
  assert.match(room()[0]!, line);
  assert.doesNotMatch(JSON.stringify(f.hints), /Secret|Second part|确认/);

  // The chat opens, but Teams refuses the message.
  delete f.state.noted;
  f.posts.length = f.hints.length = 0;
  f.refuseDm(false);
  f.failDirect();
  await f.answer("Secret total");
  assert.equal(f.hints.length, 1);
  assert.match(room()[0]!, line);
  await f.answer("Second part");
  await f.answer("Third part");
  assert.match(JSON.parse(f.posts.at(-1)!.body).text, /^我无法确认原会话里都有谁[\s\S]*\n\nThird part$/, "the first part that arrives says why it is there");
  assert.equal(f.hints.length, 1);

  // Someone who may no longer use Waka in Teams, or who left the room, is not sent anywhere.
  f.refuseDm();
  const silent = async (name: string) => {
    delete f.state.noted;
    f.hints.length = 0;
    await f.answer("Secret total");
    assert.equal(f.hints.length, 0, name);
  };
  await db.insert(tables.teamsAccessEntry).values({ connectionId: f.id.teamsConnectionId, email: f.from.email, access: "block" });
  await silent("blocked");
  await db.delete(tables.teamsAccessEntry).where(eq(tables.teamsAccessEntry.connectionId, f.id.teamsConnectionId));
  f.id.teamsUserId = randomUUID();
  await silent("not in the room");
});

test("the note about a card and the note about a withheld answer use the person's language", async t => {
  const f = await fixture(t);
  await f.nameless();
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
  const context = new ContextContainer();
  context.set(SessionKey, { sessionId: f.session.id, auth: f.session.auth });
  const expected = {
    en: [/^I need your approval/, /^I could not confirm[\s\S]*Done$/, /^I replied to you privately/], zh: [/^有一项操作/, /^我无法确认[\s\S]*Done$/, /^我私下回复你了/],
    "pt-BR": [/^Preciso da sua/, /^Não consegui confirmar[\s\S]*Done$/, /^Respondi a você/], de: [/^Ich brauche/, /^Ich konnte nicht bestätigen[\s\S]*Done$/, /^Ich habe Ihnen privat/],
  };
  for (const [locale, [card, withheld, room]] of Object.entries(expected)) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, f.id.userId));
    delete f.state.noted;
    f.posts.length = f.hints.length = 0;
    await f.open("card-" + locale, { kind: "approval", prompt: "CRM-1024?", options });
    assert.match((f.hints[0] as { text: string }).text, card!, locale);
    f.roster.push({ ...f.from, id: randomUUID(), userRole: "guest" });
    await contextStorage.run(context, () => f.adapter["content.completed"](
      { type: "content.completed", data: { kind: "text", phase: "reply", value: "Done" } }, { ...f.ctx.channel, view: emptySessionView() }));
    f.roster.pop();
    assert.match(JSON.parse(f.posts[1]!.body).text, withheld!, locale);
    assert.match((f.hints[1] as { text: string }).text, room!, locale);
  }
});

test("each question in a group chat gets its own notes once, although only the first one matches the saved reply anchor", async t => {
  const f = await fixture(t);
  Object.assign(f.id, { teamsConversationType: "groupChat" });
  Object.assign(f.state, { conversationType: "groupChat" });
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
  for (const anchor of ["root", "second-question"]) {
    f.id.teamsReplyToId = anchor;
    f.posts.length = f.hints.length = 0;
    const context = new ContextContainer();
    context.set(SessionKey, { sessionId: f.session.id, auth: f.session.auth });
    await contextStorage.run(context, async () => {
      const emit = (type: string, data: Record<string, unknown>) => f.adapter[type]({ type, data },
        { ...f.adapter.createAdapterContext({ state: f.state }), view: emptySessionView() });
      await emit("turn.started", { turnId: anchor });
      f.hints.length = 0;
      for (const card of ["first", "second"]) await emit("interaction.opened", { interactionId: anchor + card,
        request: { kind: "question", prompt: "发送报价邮件？", options } });
      assert.equal(f.posts.length, 2);
      assert.equal(f.hints.length, 1, "one note covers both cards: " + anchor);
      f.roster.push({ ...f.from, id: randomUUID(), userRole: "guest" });
      for (const value of ["First part", "Second part"]) await emit("content.completed", { kind: "text", phase: "reply", value });
      f.roster.pop();
    });
    const notes = f.posts.slice(2).map(post => JSON.parse(post.body).text);
    assert.equal(notes.length, 2, anchor);
    assert.match(notes[0], /First part$/);
    assert.equal(notes[1], "Second part");
    assert.equal(f.hints.length, 2, "the room gets one line for both parts, not the answer");
    assert.doesNotMatch(JSON.stringify(f.hints), /First part|Second part/);
  }
});

test("Teams rechecks the original room before a private-chat hint and after a 429", async t => {
  const f = await fixture(t);
  f.refuseDm();
  const addGuest = () => f.roster.push({ ...f.from, id: randomUUID(), userRole: "guest" });
  const request = { kind: "question", prompt: "Send email?", options } as const;
  addGuest();
  await f.open("changed", request);
  assert.equal(f.hints.length, 0);
  f.roster.pop();
  f.limits.set("room", addGuest);
  await assert.rejects(f.open("limited", request), /403/);
  assert.equal(f.hints.length, 1);
  f.roster.pop();
  await f.incoming({});
  assert.equal(f.posts.length, 0);
});

test("Teams delivers privately, binds the exact sender, message, session and batch, then retires the card", async t => {
  const f = await fixture(t);
  f.place("personal");
  await f.open("items", { kind: "approval", prompt: "Send 2 emails?\n• First\n• Second", options });
  assert.equal(f.posts[0]!.path, "/v3/conversations/direct/activities");
  const card = f.card();
  assert.equal(card.body[1].choices.length, 2);
  const value = { ...card.actions[0].data, selection: "2" };
  for (const change of [{ from: { ...f.from, id: "other" } }, { replyToId: "other" }, { value: { ...value, selection: "" } },
    { value: { ...value, selection: "3" } }, { conversation: { id: "not-direct", conversationType: "channel" } }]) {
    await f.incoming({ replyToId: "message-1", value, ...change });
  }
  assert.equal(f.responses.length, 0);
  await f.incoming({ replyToId: "message-1", value });
  assert.equal(f.responses[0]?.auth.attributes.batchSelection, "2");
  await f.settle("items");
  assert.equal(f.posts[1]?.path, "/v3/conversations/direct/activities/message-1");
  assert.equal(JSON.parse(f.posts[1]!.body).attachments.length, 0, "the buttons are gone");
  await f.incoming({ replyToId: "message-1", value });
  await f.incoming({ replyToId: "message-1", value });
  assert.equal(f.responses.length, 1);
  assert.deepEqual(f.posts.slice(2).map(post => [post.path, JSON.parse(post.body).text]),
    [["/v3/conversations/direct/activities", "This card was already handled or has expired. If you still need it, ask me again."]], "said once per card");
});

test("a card without a link to its conversation still arrives", async t => {
  const f = await fixture(t);
  Object.assign(f.id, { teamsReplyToId: "" });
  await f.open("bare", { kind: "approval", prompt: "Send email?", options });
  assert.deepEqual(f.card().actions.map((action: { title: string }) => action.title), ["Approve", "Deny"]);
});

test("a private message that brings back a card is also answered, unless the card belongs to that chat", async t => {
  const f = await fixture(t);
  f.refuseDm();
  await f.open("room", { kind: "question", prompt: "from the room", options });
  assert.ok(await f.incoming({ text: "What is on my calendar?" }), "the question itself is not lost");
  assert.match(f.posts[0]!.body, /from the room/);
  await f.settle("room");

  f.place("personal");
  f.failDirect();
  await assert.rejects(f.open("own", { kind: "approval", prompt: "from this chat", options }));
  f.posts.length = 0;
  assert.equal(await f.incoming({ text: "What is on my calendar?" }), undefined);
  assert.match(f.posts[0]!.body, /from this chat/);
  assert.equal(JSON.parse(f.posts[1]!.body).text, "这条消息只用来取回卡片。请先处理卡片，然后再发一次你的请求。");
  assert.equal(f.posts.length, 2);
});

test("a later group chat message with its own reply anchor gets its card there, and keeps it on record for a typed answer", async t => {
  const f = await fixture(t);
  f.place("groupChat");
  f.id.teamsReplyToId = "second-question";
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const context = new ContextContainer();
  context.set(SessionKey, { sessionId: f.session.id, auth: f.session.auth });
  const request = { kind: "approval", prompt: "发送报价邮件？\n收件人：ana@example.test", options } as const;
  await contextStorage.run(context, () => f.adapter["interaction.opened"](
    { type: "interaction.opened", data: { interactionId: "later", request } },
    { ...f.adapter.createAdapterContext({ state: f.state }), view: requireEve("#protocol/session-projection/fold.js").emptySessionView() }));
  assert.deepEqual([f.posts.length, f.hints.length], [0, 1]);
  assert.equal(f.paths.filter(path => !path.includes("/members")).at(-1), "/emea/v3/conversations/room/activities/second-question");
  assert.equal(f.state.wakaShown?.interactionId, "later");
  assert.deepEqual(Object.keys(f.state.wakaPendingApprovals ?? {}), ["later"]);
  assert.equal(f.state.replyToActivityId, "root", "the saved anchor stays with the first message");
  Object.assign(f.ctx, { view: openedView("later", request) });
  await f.settle("later");
  assert.equal(f.paths.at(-1), "/emea/v3/conversations/room/activities/room-1", "the outcome replaces the card in place");
  assert.deepEqual(texts(f.roomCard(1).body), ["发送报价邮件？", "收件人: ana@example.test", "已批准（Planner）"]);
});

test("a Teams card in a conversation with earlier turns stays on Activity until it is answered", async t => {
  const f = await fixture(t);
  f.place("personal");
  t.after(() => clearWaitingApprovals({ orgId: f.id.orgId }));
  const attach = sessions.attach;
  t.mock.method(sessions, "attach", (id: string) => id !== f.session.id ? attach(id) : { id, async *stream() {
    yield* [{ type: "turn.started" }, { type: "turn.settled" }, { type: "turn.started" }];
    yield* f.session.stream();
  } } as never);
  const listed = async () => (await listWaitingApprovals(f.id.orgId, f.id.userId)).map(card => [card.channel, card.interactionId]);
  await f.open("waiting", { kind: "approval", prompt: "Send it?", options } as never);
  assert.deepEqual(await listed(), [["teams", "waiting"]]);
  // Teams opens the chat by its own id, not by the one bots use.
  const [card] = await listWaitingApprovals(f.id.orgId, f.id.userId);
  const chat = decodeURIComponent(new URL(card!.url!).pathname.split("/")[3]!);
  assert.equal(chat, `19:${f.from.aadObjectId}_${f.botId}@unq.gbl.spaces`);
  await db.update(tables.chatStateCache).set({ updatedAt: new Date(-86_400_000) })
    .where(eq(tables.chatStateCache.cacheKey, f.session.id + "/waiting"));
  await checkWaitingApprovals();
  assert.deepEqual(await listed(), [["teams", "waiting"]]);
});

test("Teams opens the browser page with a button, not with a bare address", async t => {
  const f = await fixture(t);
  const url = "https://example.test/browser/session_1";
  const prompt = `Setall needs you on shop.example\n\n[Open the browser](${url}) and do it there yourself.`;
  await f.open("browser", { kind: "question", prompt, options: [{ id: "done", label: "Done" }] });
  assert.equal(f.hints.length, 1);
  assert.doesNotMatch(JSON.stringify(f.hints), /browser|shop/, "a live link never reaches the room");
  const { body, actions } = f.card();
  assert.deepEqual(texts(body), ["Setall needs you on shop.example", "Open the browser and do it there yourself."]);
  assert.deepEqual(actions[0], { type: "Action.OpenUrl", title: "Open the browser", url });
  assert.equal(actions[1].title, "Done");
  // The link is dead once the card is settled.
  assert.deepEqual(texts(settledCard(prompt, "Approved by Ana", "en").body), ["Setall needs you on shop.example", "Approved by Ana"]);
});

test("Teams deduplicates retries of one click without suppressing another answer on an open card", async t => {
  const f = await fixture(t);
  f.place("personal");
  await f.open("items", { kind: "approval", prompt: "Send 2 emails?\n• First\n• Second", options });
  const [approve, deny] = f.card().actions;
  const click = { id: "a".repeat(256), replyToId: "message-1", value: { ...approve.data, selection: "1" } };
  await f.incoming(click);
  await f.incoming(click);
  // A refused response leaves the interaction open. The user can revise the selection or decline.
  await f.incoming({ ...click, id: "second", value: { ...approve.data, selection: "2" } });
  await f.incoming({ ...click, id: "third", value: deny.data });
  const keys = f.responses.map(r => r.idempotencyKey);
  assert.equal(keys.length, 4);
  assert.equal(keys[0], keys[1]);
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { SessionInputQueue } = requireEve("#execution/session/input-queue.js");
  const queue = new SessionInputQueue();
  assert.deepEqual(f.responses.map(r => !!queue.enqueueDelivery(r)), [true, false, true, true]);
  assert.ok(keys.every(key => key.length <= 256));
  await f.incoming({ ...click, id: " " });
  assert.equal(f.responses.length, 4);
});

test("Teams never exposes a blocked private prompt and retries once on verified personal installation", async t => {
  const f = await fixture(t);
  await f.nameless();
  f.refuseDm();
  await f.open("budget", { kind: "approval", prompt: "私密报价\n" + budgetOffer("zh", 3_000_000), options });
  assert.equal(f.posts.length, 0);
  assert.doesNotMatch(JSON.stringify(f.hints), /私密报价|3000000|wakaCard/);
  assert.match(JSON.stringify(f.hints), /打开私聊/);
  const update = { type: "conversationUpdate", membersAdded: [{ id: f.botId }] };
  await f.incoming(update, "{}");
  await f.incoming({ conversation: { id: "ambiguous" } });
  assert.equal(f.posts.length, 0);
  await Promise.all([f.incoming(update), f.incoming(update)]);
  assert.equal(f.posts.length, 1);
  const data = f.card().actions.find((action: { data: { budget?: string } }) => action.data.budget).data;
  await f.incoming({ replyToId: "message-1", value: { ...data, budget: "9000000" } });
  assert.equal(f.responses.length, 0);
  await f.incoming({ replyToId: "message-1", value: data });
  assert.equal(f.responses[0]?.auth.attributes.budgetMicros, "3000000");
  const key = conversationKey(f.session);
  assert.ok(key);
  await pinTier(key, "call", 3_000_000);
  const result = await approveAisaBatch({
    session: f.session, request: { principal: f.session.auth.current, interactionId: "budget", callId: "call" },
    response: { principal: f.responses[0]!.auth, decision: "approve" },
  } as never);
  assert.equal(result.status, "allowed");
});

test("Teams sends a connector login only in private and drops settled requests before a retry", async t => {
  const f = await fixture(t);
  const url = connectLinkUrl({ orgId: f.id.orgId, userId: f.id.userId, memberId: f.id.memberId,
    callbackUrl: "https://example.test/callback", scope: "personal", service: "calendar", expiresAt: Date.now() + 60000 })!;
  await f.open("login", { kind: "sign-in", prompt: "Sign in", link: { url } });
  assert.equal(f.card().actions[0].url, url);
  assert.equal(f.hints.length, 1);
  assert.ok(!JSON.stringify(f.hints).includes(url), "the room is only told where the card is");
  await f.settle("login");
  assert.ok(!f.posts[1]!.body.includes(url));
  f.refuseDm();
  await f.open("stale", { kind: "question", prompt: "old", options });
  await f.settle("stale");
  await f.open("live", { kind: "question", prompt: "current", options });
  await f.incoming({});
  assert.equal(f.posts.length, 3);
  assert.match(f.posts[2]!.body, /current/);
  assert.doesNotMatch(f.posts[2]!.body, /"old"/);
});

test("Teams drops an old installation's card and does not reveal a different member's sign-in", async t => {
  const f = await fixture(t);
  const url = connectLinkUrl({ orgId: f.id.orgId, userId: randomUUID(), memberId: f.id.memberId,
    callbackUrl: "https://example.test/callback", scope: "personal", service: "calendar", expiresAt: Date.now() + 60000 })!;
  const channel = connectLinkUrl({ kind: "channel", orgId: f.id.orgId, userId: f.id.userId, memberId: f.id.memberId,
    callbackUrl: "https://example.test/callback", scope: "personal", service: "telegram", expiresAt: Date.now() + 60000 })!;
  await f.open("channel", { kind: "sign-in", prompt: "Sign in", link: { url: channel } });
  await f.open("wrong", { kind: "sign-in", prompt: "Sign in", link: { url } });
  assert.equal(f.posts.length, 0);
  f.place("personal");
  await f.open("choice", { kind: "approval", prompt: "Send email?", options });
  const value = f.card().actions[0].data;
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, f.id.teamsConnectionId));
  await db.insert(tables.teamsConnection).values({ organizationId: f.id.orgId, teamsTenantId: f.id.teamsTenantId, botId: f.botId });
  await f.incoming({ value, replyToId: "message-1" });
  assert.equal(f.responses.length, 0);
});

const texts = (value: unknown): string[] => !value || typeof value !== "object" ? [] :
  "inlines" in value ? [(value.inlines as { text: string }[]).map(run => run.text).join("")] : Object.values(value).flatMap(texts);

test("Teams approval cards show each field literally and expand long text in place", () => {
  const body = "Hi [Ana](https://example.test/x)\nTo: fake@example.test\n" + "Details. ".repeat(80) + "END";
  const prompt = singlePrompt({ actionId: "gmail.users.messages.send", account: "Sales", canAlwaysApprove: true,
    input: { to: "ana@example.test", subject: "Notes", body } }, "waka-teams");
  const card = approvalCard({ prompt, options }, { wakaCard: "key" }, "en")!;
  assert.deepEqual(texts(card.body).slice(0, 5), ["Send an email?", "Action: Send", "From: Sales", "To: ana@example.test", "Subject: Notes"]);
  assert.doesNotMatch(JSON.stringify(card), /"TextBlock"|FactSet/);
  const [short, full, more, less] = card.body.filter(block => String(block.id).startsWith("detail-"));
  assert.equal(full!.isVisible, false);
  assert.ok(texts(short).at(-1)!.endsWith("…"));
  assert.ok(texts(full).at(-1)!.endsWith("END"));
  assert.ok(texts(full).includes("To: fake@example.test"));
  // Only a genuine field has a bold label. The same words inside the message stay plain.
  const labels = JSON.stringify(full).match(/"weight":"Bolder"/g);
  assert.equal(labels?.length, 1);
  for (const [toggle, title] of [[more, "Show full text"], [less, "Show less"]] as const) {
    const [action] = toggle!.actions as { title: string; targetElements: string[] }[];
    assert.equal(action!.title, title);
    assert.deepEqual(action!.targetElements, [short!.id, full!.id, more!.id, less!.id]);
  }
  assert.deepEqual(card.actions.map(action => action.title), ["Approve", "Always approve this tool", "Deny"]);
  assert.deepEqual(card.actions[1]!.data, { wakaCard: "key", choice: "approve", always: "true" });
  const settled = texts(settledCard(prompt, "Approved by Ana", "en").body);
  assert.equal(settled.at(-1), "Approved by Ana");
  assert.ok(!settled.includes(alwaysOffer.en));
});

test("Teams cards always show every recipient, however long the list", () => {
  const cc = Array.from({ length: 30 }, (_, i) => "teammate" + i + "@example.test");
  const prompt = singlePrompt({ actionId: "gmail.users.messages.send", account: "Sales", language: "zh",
    input: { to: "ana@example.test", cc, subject: "Notes", body: "Hi" } }, "waka-teams");
  const { body } = approvalCard({ prompt, options }, { wakaCard: "key" }, "zh")!;
  assert.ok(texts(body).some(line => line.startsWith("抄送: ") && line.includes(cc[29]!)));
  assert.ok(body.every(block => block.type === "RichTextBlock"), "nothing is folded away");
});

test("a private Teams chat gets a long list as messages without buttons, then a short card that can be approved", async t => {
  const f = await fixture(t), to = Array.from({ length: 120 }, (_, i) => `guest.${i + 1}@regional-office.example.test`);
  f.place("personal");
  const answers: { interactionId: string; optionId: string }[][] = [];
  t.mock.method(sessions, "respond", async (_id: string, given: typeof answers[number]) => { answers.push(given); return {}; });
  const prompt = singlePrompt({ actionId: "gmail.users.messages.send", account: "Sales", language: "zh", direct: true,
    input: { to, subject: "Visit", body: "Hi\n121. fake@example.test" } }, "waka-teams");
  const request = { kind: "approval", prompt, options } as const;
  const pin = (id: string) => ["connector-action-target", f.id.orgId, f.id.userId, JSON.stringify([f.session.id, "call-" + id])] as const;
  const ask = async (id: string) => {
    await rememberConnectorTarget(...pin(id), heldForDetails("{}"));
    await f.open(id, request, { callId: "call-" + id });
  };
  await ask("sent");
  const list = f.posts.slice(0, -1).map((_, i) => f.card(i)), last = f.card(f.posts.length - 1);
  assert.ok(list.length > 1 && list.every(content => !content.actions));
  const lines = list.flatMap(content => texts(content.body));
  assert.deepEqual(lines.flatMap(line => /^\d+\. (.+)$/.exec(line)?.[1] ?? []), to);
  assert.ok(lines.includes("\u00a0\u00a0121. fake@example.test"), "Teams drops plain spaces, which mark message text");
  assert.deepEqual(texts(last.body), ["用 Sales 邮箱发送邮件？", `以上 ${list.length} 条消息是全部内容，共 120 位收件人。`]);
  assert.deepEqual(last.actions.map((action: { title: string }) => action.title), ["批准", "拒绝"]);
  assert.equal(await approveConnectorTarget(...pin("sent")), true);
  const count = f.posts.length;
  f.failDirect();
  await ask("lost");
  assert.equal(f.posts.length, count + 1, "nothing follows a message that Teams did not take");
  assert.deepEqual(answers.flat().map(({ interactionId, optionId }) => [interactionId, optionId]), [["lost", "deny"]]);
  assert.equal(await approveConnectorTarget(...pin("lost")), false);
  await f.incoming({ text: "hello" });
  assert.equal(f.posts.length, count + 1, "the next message brings no card for it either");
  f.failDirect(list.length);
  await ask("no-card");
  await f.incoming({ text: "hello" });
  assert.equal(f.posts.length, count + 1 + list.length + 1, "nothing follows a card that Teams did not take");
  assert.deepEqual(answers.flat().slice(1).map(({ interactionId, optionId }) => [interactionId, optionId]), [["no-card", "deny"]]);
  assert.equal(await approveConnectorTarget(...pin("no-card")), false);
});

test("Teams never receives an ISO time as a whole run, which it would rewrite", () => {
  const time = "2027-01-05T02:00:00Z";
  const { body } = approvalCard({ prompt: "Create this event?\nStart: " + time, options }, { wakaCard: "key" }, "en")!;
  assert.ok(texts(body).includes("Start: " + time));
  assert.ok(!JSON.stringify(body).includes(time));
});

test("Teams accepts always approve only from a card that offered it", async t => {
  const f = await fixture(t);
  f.place("personal");
  await f.open("once", { kind: "approval", prompt: "Send email?", options });
  const plain = f.card().actions[0].data;
  await f.incoming({ replyToId: "message-1", value: { ...plain, always: "true" } });
  assert.equal(f.responses.length, 0);
  await f.open("always", { kind: "approval", prompt: "发送邮件？\n" + alwaysOffer.zh, options });
  const [approve, always, deny] = f.card(1).actions;
  assert.equal(always.title, "始终允许此工具");
  await f.incoming({ replyToId: "message-2", value: always.data });
  assert.equal(f.responses[0]?.auth.attributes.alwaysApprove, "always");
  await f.incoming({ replyToId: "message-2", value: approve.data });
  assert.equal(f.responses[1]?.auth.attributes.alwaysApprove, undefined);
  await f.incoming({ replyToId: "message-2", value: { ...deny.data, always: "true" } });
  assert.equal(f.responses[2]?.auth.attributes.alwaysApprove, undefined);
});

/** The session as Eve shows it once the card is open. */
const openedView = (interactionId: string, request: InteractionRequest) => foldEvents(emptySessionView(), [
  { type: "call.requested", data: { callId: "send", capability: { kind: "tool", name: "connector_execute_action" }, owner: { turnId: "turn" } } } as const,
  { type: "interaction.opened", data: { interactionId, subject: { callId: "send" }, request } } as const,
].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })));

test("Teams keeps the reviewed content and names who decided", async t => {
  const f = await fixture(t);
  f.place("personal");
  const request = { kind: "approval", prompt: "Send an email?\nTo: ana@example.test", options } as const;
  await f.open("named", request);
  Object.assign(f.ctx, { view: openedView("named", request) });
  await f.settle("named");
  const card = JSON.parse(f.posts[1]!.body).attachments[0].content;
  assert.deepEqual(texts(card.body), ["Send an email?", "To: ana@example.test", "Approved by Planner"]);
  assert.deepEqual(card.actions, []);
  await f.open("plain", request);
  await f.settle("plain");
  assert.equal(JSON.parse(f.posts[3]!.body).text, "Approved by Planner");
});

test("a card of a question says which option was chosen, not that it was approved", async t => {
  const f = await fixture(t);
  f.place("personal");
  const request = { kind: "question", prompt: "Which tone?", options: [{ id: "a", label: "Warm" }, { id: "b", label: "Formal" }] } as const;
  await f.open("tone", request);
  Object.assign(f.ctx, { view: openedView("tone", request) });
  await f.settle("tone", { optionId: "a" });
  assert.deepEqual(texts(JSON.parse(f.posts[1]!.body).attachments[0].content.body), ["Which tone?", "回答：Warm"]);
});

for (const type of ["channel", "groupChat"] as const) test("an approval from an internal " + type + " is answered there, by the requester alone", async t => {
  const f = await fixture(t);
  t.after(() => clearWaitingApprovals({ orgId: f.id.orgId }));
  const conversationId = type === "channel" ? "room;messageid=root" : "room";
  f.place(type, conversationId);
  const colleague = f.addColleague();
  const events = captureProductEvents(t);
  const request = { kind: "approval", prompt: "发送报价邮件？\n收件人：ana@example.test", options } as const;
  await f.open("quote", request);
  assert.deepEqual([f.posts.length, f.hints.length], [0, 1], "no private card, and no note that points elsewhere");
  assert.ok(f.paths.includes(`/emea/v3/conversations/${encodeURIComponent(conversationId)}/activities/root`));
  const card = f.roomCard();
  assert.deepEqual(texts(card.body), ["等待 Planner 批准或拒绝。", "发送报价邮件？", "收件人: ana@example.test"]);
  assert.deepEqual(card.actions.map((action: { data: { choice: string } }) => action.data.choice), ["approve", "deny"]);
  const [waiting] = await listWaitingApprovals(f.id.orgId, f.id.userId);
  assert.equal(waiting!.direct, false);
  assert.equal(new URL(waiting!.url!).pathname, "/l/message/room/root", "Activity opens the request, where the card is");

  const conversation = { id: conversationId, conversationType: type, tenantId: f.id.teamsTenantId, isGroup: true };
  const click = { text: "", conversation, replyToId: "room-1", value: card.actions[0].data };
  const lines = () => f.hints.slice(1).map(hint => (hint as { text: string }).text);
  for (const attempt of ["first", "again"]) assert.equal(await f.incoming({ ...click, from: colleague }), undefined, attempt);
  assert.equal(f.responses.length, 0);
  assert.deepEqual(lines(), ["这张卡片只有 Planner 能处理。"], "said once, and never that the card expired");
  for (let i = 0; i < 2; i++) {
    const rejected = await events.next();
    assert.deepEqual([rejected.event, rejected.distinct_id], ["waka_approval_action_failed", "org:" + f.id.orgId], "a colleague's click names nobody");
    assert.deepEqual(ownProperties(rejected), { product: "waka", source: "agent", org_id: f.id.orgId, channel: "teams", chat_type: "group", trigger: "message", reason: "wrong_requester" });
  }

  // Nothing is revealed or answered unless the click comes from this very card.
  const elsewhere = [{ replyToId: "other" }, { recipient: { id: "other" } }, { conversation: { ...conversation, id: "other" } },
    { channelData: { tenant: { id: randomUUID() } }, conversation: { ...conversation, tenantId: undefined } }];
  for (const change of elsewhere) for (const from of [f.from, { ...colleague, id: randomUUID() }]) await f.incoming({ ...click, from, ...change });
  // Teams did not confirm who clicked.
  await f.incoming({ ...click, from: { ...f.from, aadObjectId: undefined } });
  assert.deepEqual([f.responses.length, lines().length], [0, 1]);

  const reads = f.paths.length;
  assert.equal(await f.incoming(click), undefined, "a click starts no turn");
  assert.deepEqual(f.paths.slice(reads), [`/emea/v3/conversations/room/members/${f.from.id}`], "one read confirms the requester");
  await f.incoming({ ...click, conversation: { ...conversation, id: type === "channel" ? "room" : "room;messageid=room-1" } });
  assert.deepEqual(f.responses.map(response => [response.auth.principalId, response.auth.attributes.teamsConversationId]),
    [[f.id.userId, conversationId], [f.id.userId, conversationId]]);

  Object.assign(f.ctx, { view: openedView("quote", request) });
  await f.settle("quote");
  assert.equal(f.paths.at(-1), "/emea/v3/conversations/room/activities/room-1");
  const settled = f.roomCard(f.hints.length - 1);
  assert.deepEqual(texts(settled.body), ["发送报价邮件？", "收件人: ana@example.test", "已批准（Planner）"]);
  assert.deepEqual(settled.actions, []);
  for (const from of [f.from, colleague]) await f.incoming({ ...click, from });
  assert.deepEqual(lines().filter(line => line?.startsWith("This card was already handled")).length, 1, "a late click is told once that it is over");
  assert.equal(f.responses.length, 2);
  assert.equal(f.posts.length, 0);
});

test("a guest never sees a new approval card, and one who joins later does not stop the requester", async t => {
  const f = await fixture(t);
  const request = { kind: "approval", prompt: "发送报价邮件？", options } as const;
  f.limits.set("room", () => { f.roster.push({ ...f.from, id: randomUUID(), aadObjectId: randomUUID(), userRole: "guest" }); });
  await f.open("limited", request);
  assert.deepEqual([f.posts.length, f.hints.length], [1, 1], "Teams refused the only post to the room");
  assert.equal(f.posts[0]!.path, "/v3/conversations/direct/activities");
  assert.deepEqual(texts(f.card().body), ["发送报价邮件？"]);
  assert.equal(f.card().actions.at(-1).title, "查看原会话");
  await f.settle("limited");
  assert.equal(f.posts[1]!.path, "/v3/conversations/direct/activities/message-1", "the private card is the one on record");
  assert.equal(f.card(1).actions[0].title, "查看原会话");

  f.roster.pop();
  const colleague = f.addColleague();
  await f.open("open", request);
  assert.equal(f.posts.length, 2);
  const click = { text: "", conversation: { id: "room", conversationType: "channel", tenantId: f.id.teamsTenantId }, replyToId: "room-2",
    value: f.roomCard(1).actions[0].data };
  await f.addGuest();
  await f.incoming({ ...click, from: colleague });
  assert.equal(f.hints.length, 2, "nobody is named in a room with a guest");
  await f.incoming(click);
  assert.equal(f.responses.length, 1);
  await f.open("next", request);
  assert.deepEqual([f.posts.length, f.hints.length], [3, 2]);
});

test("an approval card Teams did not take in the room comes back with a private message", async t => {
  const f = await fixture(t);
  f.failRoom();
  await f.open("lost", { kind: "budget", prompt: "Continue?", options });
  assert.deepEqual([f.posts.length, f.hints.length], [0, 2]);
  assert.match((f.hints[1] as { text: string }).text, /^请打开和 Setall 的私聊/);
  assert.ok(await f.incoming({ text: "hello" }));
  assert.match(f.posts[0]!.body, /Continue\?/);
  await f.incoming({ replyToId: "message-1", value: f.card().actions[0].data });
  assert.equal(f.responses.length, 1);
  await db.delete(tables.member).where(eq(tables.member.id, f.id.memberId));
  await f.incoming({ replyToId: "message-1", value: f.card().actions[0].data });
  assert.equal(f.responses.length, 1, "someone who left the team answers nothing");
});

for (const shared of [false, true]) test("Teams accepts a voice note in " + (shared ? "an internal channel" : "private chat"), async t => {
  const f = await fixture(t);
  const place = shared ? { conversation: { id: "room", conversationType: "channel", tenantId: f.id.teamsTenantId },
    replyToId: "root", text: "<at>Bot</at>", entities: [{ type: "mention", mentioned: { id: f.botId }, text: "<at>Bot</at>" }] } : { text: "" };
  const turn = await f.incoming({ ...place, attachments: [{ contentType: "audio/mp4", name: "clip.m4a",
    contentUrl: "https://smba.trafficmanager.net/emea/v3/attachments/clip/views/original" }] });
  assert.ok(turn && Array.isArray(turn.message));
  const [file] = turn.message;
  assert.equal(file.mediaType, "audio/mp4");
  const voice = voiceFixture(t, turn.auth, { filename: file.filename, mediaType: file.mediaType });
  const content = (await voice.run())?.content ?? "";
  assert.ok(content.includes(voice.gateway.text));
  assert.match(content, /Uncertain speaker.*answer questions.*confirm.*approvals/i);
});

test("an unavailable Teams recording asks for a repeat in the member's language without transcription", async t => {
  const f = await fixture(t);
  await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, f.id.userId));
  const turn = await f.incoming({ text: "", attachments: [{ contentType: "audio/mp4",
    contentUrl: "https://example.test/v3/attachments/clip/views/original" }] });
  assert.ok(turn?.metadata?.missingVoice);
  const voice = voiceFixture(t, turn.auth, undefined, "", turn.metadata);
  assert.match((await voice.run())?.content ?? "", /Chinese[\s\S]*again or type/);
  assert.equal(voice.gateway.calls, 0);
});
