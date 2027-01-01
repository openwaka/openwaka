import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { teamsMembership } from "./teams-member";
import { teamsMessaging } from "./teams-messaging";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");

after(async () => { await db.$client.end(); });

type Sent = { key: string; text: unknown; context: string; id: string; attributes: Record<string, unknown> };
type Fields = Record<string, unknown>;

/** A linked team with two members, one guest, and an adapter whose sessions record what Eve would keep. */
async function workspace(t: import("node:test").TestContext) {
  const org = randomUUID(), tenant = randomUUID(), bot = { id: "bot" };
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: org, TEAMS_APP_ID: randomUUID(),
    TEAMS_APP_PASSWORD: randomUUID(), BETTER_AUTH_URL: "https://example.test", CHANNEL_SECRET_KEY: randomUUID() });
  const person = (id: string, name: string, userRole = "user") => {
    const email = randomUUID() + "@example.test";
    return { id, name, aadObjectId: randomUUID(), tenantId: tenant, userRole, email, userPrincipalName: email };
  };
  const alice = person("alice", "Alice"), bob = person("bob", "Bob"), guest = person("guest", "Guest", "guest");
  const users = [alice, bob].map(p => ({ id: randomUUID(), email: p.email, emailVerified: true, name: p.name }));
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + org));
    await db.delete(tables.organization).where(eq(tables.organization.id, org));
    await db.delete(tables.user).where(inArray(tables.user.id, users.map(u => u.id)));
  });
  await db.insert(tables.organization).values({ id: org, name: org, slug: org });
  await db.insert(tables.user).values(users);
  await db.insert(tables.member).values(users.map(u => ({ id: randomUUID(), organizationId: org, userId: u.id, role: "member" as const })));
  await db.insert(tables.teamsConnection).values({ organizationId: org, teamsTenantId: tenant, botId: bot.id, serviceUrl,
    createdAt: new Date(Date.now() - 2 * 86_400_000) });
  const roster = [alice, bob];
  let rosterReads = 0;
  t.mock.method(teamsMembership, "channelMembers", async () => {
    rosterReads++;
    return roster.map(p => ({ tenantId: tenant, aadObjectId: p.aadObjectId, roles: p.userRole === "guest" ? ["guest"] : [] }));
  });
  const posts: { id: string; text: string }[] = [];
  const refusals: number[] = [];
  let delay = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (hostname === "graph.microsoft.com") return new Response(null, { status: 404 });
    if (delay && pathname.includes("/members")) await sleep(delay);
    if (pathname.endsWith("/pagedmembers")) return Response.json({ members: roster });
    if (pathname.endsWith("/members")) return Response.json(roster);
    if (pathname.includes("/members/")) return Response.json([alice, bob, guest].find(p => pathname.endsWith("/" + p.id)));
    const status = refusals.shift();
    if (status) return new Response(null, { status });
    const id = randomUUID();
    posts.push({ id, text: JSON.parse(String(init.body)).text });
    return Response.json({ id });
  });
  const channel = teamsMessaging({ credentials: { webhookVerifier: () => true, tokenProvider: () => "fixture" } });
  const route = channel.routes[0]!;
  assert.ok(route.transport !== "websocket");
  const sent: Sent[] = [];
  const sessions = new Map<string, Fields[]>();
  const states = new Map<string, Fields>();
  async function deliver(from: typeof alice, fields: Fields) {
    const pending: Promise<unknown>[] = [];
    const type = (fields.conversation as { conversationType?: string }).conversationType;
    await route.handler(new Request("https://example.test/eve/v1/teams", { method: "POST", body: JSON.stringify({
      type: "message", id: String(Date.now()), channelId: "msteams", timestamp: new Date().toISOString(), from, serviceUrl, recipient: bot,
      ...fields, channelData: { tenant: { id: tenant }, ...(type === "channel" && { team: { aadGroupId: org } }), ...(fields.channelData as Fields) },
    }) }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      from: (key: string) => ({
        async send(text: unknown, options: { auth: { attributes: Fields }; context: string[]; idempotencyKey: string; metadata?: Fields; state: Fields }) {
          const log = sessions.get(key) ?? [];
          sessions.set(key, log);
          if (log.some(event => event.id === options.idempotencyKey)) return;
          log.push({ id: options.idempotencyKey, type: "delivery.admitted", meta: { at: new Date().toISOString() }, data: { metadata: options.metadata } });
          states.set(key, options.state);
          sent.push({ key, text, id: options.idempotencyKey, context: options.context.join("\n"), attributes: options.auth.attributes });
        },
      }),
      resolveSession: async (key: string) => sessions.has(key) ? { async *stream() { yield* sessions.get(key)!; } } : undefined,
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
  }
  const adapter = Reflect.get(channel, "adapter");
  /** Post Waka's answer to a request the way the session does. Returns the Teams message ID. */
  async function answer(request: Sent, text: string) {
    const current = { authenticator: "waka-teams", principalType: "user", principalId: request.attributes.userId, attributes: request.attributes };
    const context = new ContextContainer();
    context.set(SessionKey, { sessionId: request.key, auth: { current }, turn: { id: "turn" } });
    await contextStorage.run(context, () => adapter["content.completed"](
      { type: "content.completed", data: { partId: "reply", kind: "text", phase: "reply", value: text }, scope: { turnId: "turn" } },
      { ...adapter.createAdapterContext({ state: { ...adapter.state, ...states.get(request.key) } }), view: emptySessionView() }));
    return posts.at(-1)!.id;
  }
  return { org, alice, bob, guest, roster, posts, refusals, slow: (milliseconds: number) => { delay = milliseconds; }, sent, sessions, deliver, answer, rosterReads: () => rosterReads };
}

const group = { id: "group", conversationType: "groupChat", isGroup: true };
const mention = [{ type: "mention", mentioned: { id: "bot" }, text: "<at>Bot</at>" }];
const ask = (text: string) => ({ text: "<at>Bot</at> " + text, entities: mention });
const edited = { type: "messageUpdate", channelData: { eventType: "editMessage" } };

test("a group mention sees who said what, including Setall's own answers, and each message only once per person", async t => {
  const w = await workspace(t);
  const base = Date.now() - 10 * 60_000;
  const at = (minutes: number) => ({ id: String(base + minutes * 60_000), timestamp: new Date(base + minutes * 60_000).toISOString() });
  await w.deliver(w.alice, { ...at(0), conversation: group, text: "The launch moved to Friday" });
  await w.deliver(w.bob, { ...at(1), conversation: group, text: "Budget is 4,000" });
  assert.equal(w.sent.length, 0, "background never starts a turn");
  await w.deliver(w.alice, { ...at(2), conversation: group, ...ask("tidy up the above") });
  assert.match(w.sent[0]!.context, /Alice: The launch moved to Friday\nBob: Budget is 4,000\n<\/teams_channel_context>/);
  assert.doesNotMatch(w.sent[0]!.context, /tidy up/);
  await w.answer(w.sent[0]!, "Launch: Friday. Budget: 4,000.");
  await w.deliver(w.bob, { ...at(5), conversation: group, ...ask("make it a table") });
  assert.match(w.sent[1]!.context, /Alice: tidy up the above/);
  await w.deliver(w.alice, { ...at(6), conversation: group, ...ask("shorter please") });
  assert.doesNotMatch(w.sent[2]!.context, /Budget is 4,000/, "this session already received it");
  assert.match(w.sent[2]!.context, /Bob: make it a table/);
  const later = { id: String(Date.now()), conversation: group };
  await w.deliver(w.bob, { ...later, ...ask("and now?") });
  assert.match(w.sent[3]!.context, /Setall: Launch: Friday\. Budget: 4,000\./, "a colleague can refer to an answer Setall posted");
});

test("someone added to a group chat does not get earlier messages through Setall", async t => {
  const w = await workspace(t);
  const at = (secondsAgo: number) => {
    const time = Date.now() - secondsAgo * 1000;
    return { id: String(time), timestamp: new Date(time).toISOString(), conversation: group };
  };
  await w.deliver(w.alice, { ...at(60), text: "Bob is leaving in May" });
  const late = { ...at(50), text: "Keep it quiet" };
  const carol = { ...w.alice, id: "carol", name: "Carol", aadObjectId: randomUUID() };
  w.roster.push(carol);
  const join = (seconds: number, id: string) => w.deliver(w.alice, { ...at(seconds), type: "conversationUpdate", text: undefined, membersAdded: [{ id }] });
  await join(40, carol.id);
  await w.deliver(w.alice, late); // Its checks finished after the join.
  await join(1, "bot"); // Waka itself never hides anything.
  await w.deliver(w.alice, { ...at(30), text: "Welcome Carol" });
  await w.deliver(w.bob, { ...at(0), ...ask("summarize the above") });
  assert.match(w.sent[0]!.context, /Alice: Welcome Carol/);
  assert.doesNotMatch(w.sent[0]!.context, /leaving|quiet/);
});

test("channel threads stay separate, start with their first post, and an external room stores nothing", async t => {
  const w = await workspace(t);
  const base = Date.now() - 10 * 60_000;
  const post = (minutes: number, root?: string) => {
    const id = String(base + minutes * 60_000);
    return { id, timestamp: new Date(Number(id)).toISOString(),
      conversation: { id: "room" + (root ? ";messageid=" + root : ""), conversationType: "channel" }, ...(root && { replyToId: root }) };
  };
  const first = post(0), second = post(1);
  await w.deliver(w.alice, { ...first, text: "Plan for Berlin" });
  await w.deliver(w.bob, { ...second, text: "Plan for Lisbon" });
  await w.deliver(w.bob, { ...post(2, first.id), text: "Hotel is booked" });
  await w.deliver(w.bob, { ...post(3, second.id), text: "Flights are late" });
  const reads = w.rosterReads();
  await w.deliver(w.bob, { ...post(4, first.id), text: "Train at nine" });
  assert.equal(w.rosterReads(), reads, "background from a recently verified sender needs no roster read");
  await w.deliver(w.alice, { ...post(5, first.id), ...ask("summarize") });
  assert.match(w.sent[0]!.context, /Alice: Plan for Berlin\nBob: Hotel is booked\nBob: Train at nine\n/);
  assert.doesNotMatch(w.sent[0]!.context, /Lisbon|Flights/);

  const outside = { id: "mixed", conversationType: "groupChat", isGroup: true };
  w.roster.push(w.guest);
  const rows = () => db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + w.org));
  const before = await rows();
  await w.deliver(w.guest, { conversation: outside, text: "Guest note" });
  await w.deliver(w.alice, { conversation: outside, text: "Internal note" });
  assert.equal(await rows(), before);
});

test("adding a mention to a recent message starts one request, however often it is edited", async t => {
  const w = await workspace(t);
  const events = captureProductEvents(t);
  const sentAt = Date.now() - 60_000;
  const message = { id: String(sentAt), timestamp: new Date(sentAt).toISOString(), conversation: group };
  await w.deliver(w.alice, { ...message, text: "Compare the two quotes" });
  await w.deliver(w.alice, { ...message, ...edited, text: "Compare the three quotes" });
  assert.equal(w.sent.length, 0, "an edit without a mention is not a request");
  const update = { ...message, ...edited, ...ask("Compare the three quotes") };
  await Promise.all([w.deliver(w.alice, update), w.deliver(w.alice, update)]);
  await w.deliver(w.alice, { ...update, ...ask("Compare the four quotes") });
  assert.deepEqual(w.sent.map(s => s.text), ["Compare the three quotes"]);
  assert.equal(w.sent[0]!.attributes.teamsReplyToId, message.id, "the answer goes to the edited message");
  const event = await events.next();
  assert.equal(event.event, "waka_follow_up_received");
  assert.deepEqual(ownProperties(event), { product: "waka", source: "agent", org_id: w.org,
    channel: "teams", chat_type: "group", trigger: "message", kind: "edited_mention" });

  // Later readers see the corrected text, and a deleted message disappears.
  const note = { id: String(sentAt + 1), timestamp: new Date(sentAt + 1).toISOString(), conversation: group };
  await w.deliver(w.alice, { ...note, text: "Password is swordfish" });
  await w.deliver(w.alice, { ...note, type: "messageDelete", channelData: { eventType: "softDeleteMessage" } });
  await w.deliver(w.bob, { conversation: group, ...ask("what changed?") });
  assert.match(w.sent[1]!.context, /Alice: Compare the four quotes/);
  assert.doesNotMatch(w.sent[1]!.context, /two quotes|swordfish/);

  // Fixing a typo in a request that already ran, or editing yesterday's message, starts nothing.
  const handled = { id: String(Date.now()), conversation: group };
  await w.deliver(w.bob, { ...handled, ...ask("cuont them") });
  await w.deliver(w.bob, { ...handled, ...edited, ...ask("count them") });
  await w.deliver(w.bob, { ...edited, id: String(Date.now() - 86_400_001), conversation: group, ...ask("old") });
  await w.deliver(w.bob, { ...edited, id: "1", conversation: { id: "dm", conversationType: "personal" }, ...ask("private") });
  assert.equal(w.sent.length, 3);
});

test("an edit that adds the mention and the message it edits produce one answer", async t => {
  const w = await workspace(t);
  // Waka answered here before, so an unmentioned message starts a turn as well.
  await w.deliver(w.alice, { id: "1", conversation: group, ...ask("hello") });
  await w.answer(w.sent[0]!, "Hi.");
  for (const [index, early] of [false, true].entries()) {
    const message = { id: String(Date.now() - 100 + index), conversation: group };
    const start = w.sent.length, before = w.posts.length;
    await w.deliver(w.alice, { ...message, text: "Which quote is lower?" });
    const follow = w.sent[start]!;
    assert.equal(follow.attributes.teamsFollow, "true");
    if (early) await w.answer(follow, "The second one.");
    await w.deliver(w.alice, { ...message, ...edited, ...ask("Which quote is lower?") });
    assert.equal(w.sent.length, start + (early ? 1 : 2), "an answered message needs no second turn");
    if (!early) {
      await w.answer(follow, "The second one.");
      await w.answer(w.sent[start + 1]!, "The second one.");
    }
    assert.equal(w.posts.length, before + 1);
    if (!early) assert.match(w.sent[start + 1]!.context, /may never have been delivered/);
  }
  // A check that keeps failing posts nothing and leaves the message open for the edit.
  const blocked = { id: String(Date.now() - 40), conversation: group, text: "Which quote is oldest?" };
  await w.deliver(w.alice, blocked);
  const posted = w.posts.length;
  w.roster.push(w.guest);
  await w.answer(w.sent.at(-1)!, "The fourth one.");
  w.roster.pop();
  assert.equal(w.posts.length, posted);
  const turnsBefore = w.sent.length;
  await w.deliver(w.alice, { ...blocked, ...edited, ...ask("Which quote is oldest?") });
  assert.equal(w.sent.length, turnsBefore + 1);
  // Once part of the answer was posted, a refused later part does not reopen the message.
  const partial = { id: String(Date.now() - 30), conversation: group, text: "Which quote is best?" };
  await w.deliver(w.alice, partial);
  await w.answer(w.sent.at(-1)!, "The fifth one.");
  w.refusals.push(403);
  await assert.rejects(w.answer(w.sent.at(-1)!, "It is also the cheapest."));
  const turnsAfter = w.sent.length;
  await w.deliver(w.alice, { ...partial, ...edited, ...ask("Which quote is best?") });
  assert.equal(w.sent.length, turnsAfter);
  // Only an answer that Teams certainly refused leaves the message open for the edit.
  for (const [status, turns] of [[403, 2], [502, 1]] as const) {
    const message = { id: String(Date.now() - status), conversation: group };
    const start = w.sent.length, before = w.posts.length;
    await w.deliver(w.alice, { ...message, text: "Which quote is higher?" });
    w.refusals.push(status);
    await assert.rejects(w.answer(w.sent[start]!, "The first one."));
    await w.deliver(w.alice, { ...message, ...edited, ...ask("Which quote is higher?") });
    assert.equal(w.sent.length, start + turns, String(status));
    if (turns === 2) await w.answer(w.sent[start + 1]!, "The first one.");
    assert.equal(w.posts.length, before + turns - 1);
  }
  // The edit can also finish its checks before the original mention. A retry of the original still reaches Eve.
  const mentioned = { id: String(Date.now() - 5), conversation: group, ...ask("count them") };
  const start = w.sent.length;
  await w.deliver(w.bob, { ...mentioned, ...edited });
  await w.deliver(w.bob, mentioned);
  assert.equal(w.sent.length, start + 1);
});

test("slow directory reads before a reply do not discard the answer", async t => {
  const w = await workspace(t);
  await w.deliver(w.alice, { id: "1", conversation: group, ...ask("hello") });
  await w.answer(w.sent[0]!, "Hi.");
  await w.deliver(w.alice, { id: "2", conversation: group, text: "Which quote is newer?" });
  await w.deliver(w.bob, { id: "3", conversation: group, ...ask("list the quotes") });
  const before = w.posts.length;
  assert.deepEqual(w.sent.slice(1).map(request => request.attributes.teamsFollow), ["true", undefined]);
  // Each check reads the sender and then the members.
  w.slow(2700);
  await Promise.all([w.answer(w.sent[1]!, "The third one."), w.answer(w.sent[2]!, "One, two, three.")]);
  assert.deepEqual(w.posts.slice(before).map(post => post.text).sort(), ["One, two, three.", "The third one."]);
});

test("a thumbs up answers only the asker's newest question and never a pending approval", async t => {
  const w = await workspace(t);
  const dm = { id: "dm", conversationType: "personal" };
  const react = (from: typeof w.alice, replyToId: string, conversation: Fields = group, type = "like") =>
    w.deliver(from, { type: "messageReaction", id: "f:" + randomUUID(), conversation, replyToId, reactionsAdded: [{ type }] });
  await w.deliver(w.alice, { conversation: group, ...ask("draft the notice") });
  const statement = await w.answer(w.sent[0]!, "Here is the draft.");
  await react(w.alice, statement);
  const question = await w.answer(w.sent[0]!, "Should I add the **dates**?");
  await react(w.bob, question);
  await react(w.alice, question, group, "sad");
  assert.equal(w.sent.length, 1);
  await Promise.all([react(w.alice, question), react(w.alice, question, group, "2705_whiteheavycheckmark")]);
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[1]!.text, "👍");
  assert.equal(w.sent[1]!.key, w.sent[0]!.key, "the same conversation continues");
  assert.match(w.sent[1]!.context, /never approves an action that needs an approval card/);

  const stale = await w.answer(w.sent[1]!, "Send it today?");
  await new Promise(resolve => setTimeout(resolve, 5));
  await w.deliver(w.alice, { id: randomUUID(), conversation: group, ...ask("wait, change the title") });
  await react(w.alice, stale);
  assert.equal(w.sent.length, 3, "a newer message replaced the question");

  const waiting = await w.answer(w.sent[2]!, "Shall I send it?");
  w.sessions.get(w.sent[2]!.key)!.push({ type: "interaction.opened", data: { interactionId: "approval" } });
  await react(w.alice, waiting);
  assert.equal(w.sent.length, 3, "an open approval needs its card");

  await w.deliver(w.bob, { id: randomUUID(), conversation: dm, text: "plan my week" });
  const personal = await w.answer(w.sent[3]!, "要从周一开始吗？");
  await react(w.bob, personal, dm, "yes-tone3");
  assert.equal(w.sent[4]?.text, "👍");
});
