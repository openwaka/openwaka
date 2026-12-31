import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";

import toolset, { interactiveTools } from "../tools/teams_rooms";
import { reminderTools } from "../tools/reminders";
import { teamsMessageText } from "./teams-room-history";
import { rememberTeamsRoom, trackTeamsRooms } from "./teams-rooms";
import { readTeamsDestination, teamsDestination } from "./teams-scheduled";
import { memberAuth } from "./whatsapp-auth";
import { approvalCard } from "./approval-fixture";
import { reasonCopy } from "./connector-approval-copy";
import { scriptedDecisions } from "./decision-fixture";

after(async () => { await db.$client.end(); });

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const sales = "19:sales@thread.tacv2", deals = "19:deals@thread.tacv2", board = "19:board@thread.tacv2";
const ops = "19:ops@thread.tacv2", hr = "19:hr@thread.tacv2", group = "19:trio@thread.v2", foreign = "19:foreign@thread.v2", mixed = "19:mixed@thread.v2";

type Person = { id: string; aadObjectId: string; name: string; email: string; guest?: boolean };

async function world(t: TestContext) {
  const orgId = randomUUID(), tenant = randomUUID(), connectionId = randomUUID(), userId = randomUUID();
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    BETTER_AUTH_URL: "https://example.test", CHANNEL_SECRET_KEY: randomUUID(), WAKA_MODEL: "", WAKA_MODEL_BASE_URL: "" });
  const person = (name: string, email = randomUUID() + "@example.test", guest = false): Person =>
    ({ id: "29:" + name.replaceAll(" ", ""), aadObjectId: randomUUID(), name, email, guest });
  const sam = person("Sam Ortiz"), kim = person("Kim Lee"), kimPark = person("Kim Park"), lee = person("Lee Moss"), outsider = person("Pat Guest", undefined, true);
  const groups = { [sales]: randomUUID(), [ops]: randomUUID(), [hr]: randomUUID() };
  const rosters: Record<string, Person[]> = {
    [sales]: [sam, kim], [deals]: [sam, kim], [board]: [kim], [ops]: [sam, lee], [hr]: [kim, kimPark],
    [group]: [sam, kim, kimPark], [foreign]: [kim, lee], [mixed]: [sam, outsider],
  };
  const teams: Record<string, { name: string; channels: object[] }> = {
    [sales]: { name: "Sales", channels: [{ id: sales, type: "standard" }, { id: deals, name: "Deals", type: "standard" }, { id: board, name: "Board", type: "private" }] },
    [ops]: { name: "Operations", channels: [{ id: ops }] },
    [hr]: { name: "HR", channels: [{ id: hr }] },
  };
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId, replyLanguage: "en" });
  await db.insert(tables.user).values({ id: userId, name: sam.name, email: sam.email, emailVerified: true });
  await db.insert(tables.member).values({ id: userId, userId, organizationId: orgId, role: "member" });
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenant, botId: "bot", serviceUrl });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, [userId]));
  });
  for (const id of [sales, ops, hr]) await rememberTeamsRoom(connectionId, id, { channelData: { team: { id } } });
  for (const id of [group, foreign, mixed]) await rememberTeamsRoom(connectionId, id, {}, "groupChat");

  const sent: { path: string; body: { text?: string; members?: { id: string }[] } }[] = [];
  const graph: { path: string; query: URLSearchParams }[] = [];
  let answer: (path: string, query: URLSearchParams) => { status?: number; body?: unknown } = () => ({ body: { value: [] } });
  let sendStatus = 201;
  // Conversations whose members Teams does not return, and every conversation asked about.
  const broken = new Set<string>(), checked = new Set<string>();
  let checks = 0;
  const profile = (p: Person) => ({ id: p.id, aadObjectId: p.aadObjectId, name: p.name, email: p.email, userPrincipalName: p.email, tenantId: tenant, userRole: p.guest ? "guest" : "user" });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    if (url.pathname.endsWith("/oauth2/v2.0/token")) return json({ access_token: "token", token_type: "Bearer", expires_in: 3600 });
    const path = decodeURIComponent(url.pathname);
    if (url.hostname === "graph.microsoft.com") {
      const room = path.match(/\/channels\/([^/]+)\/allMembers$/)?.[1];
      if (room) {
        const value = rosters[room]!.map(p => ({ "@odata.type": "#microsoft.graph.aadUserConversationMember", id: p.id, userId: p.aadObjectId, tenantId: tenant, roles: p.guest ? ["guest"] : [], email: p.email }));
        return json({ value, "@odata.count": value.length });
      }
      graph.push({ path, query: url.searchParams });
      const { status = 200, body = {} } = answer(path, url.searchParams);
      return json(body, status);
    }
    const team = path.match(/\/v3\/teams\/([^/]+)(\/conversations)?$/);
    if (team) {
      const found = teams[team[1]!]!;
      return json(team[2] ? { conversations: found.channels } : { id: team[1], name: found.name, aadGroupId: groups[team[1] as keyof typeof groups] });
    }
    const members = path.match(/\/v3\/conversations\/([^/]+)\/(members|pagedmembers)(?:\/([^/]+))?$/);
    if (members) {
      checked.add(members[1]!);
      checks++;
      if (broken.has(members[1]!)) return json({}, 503);
      const roster = members[1] === "dm-sam" ? [sam] : rosters[members[1]!] ?? [];
      if (members[3]) {
        const found = roster.find(p => p.id === members[3]);
        return found ? json(profile(found)) : json({}, 404);
      }
      return json(members[2] === "members" ? roster.map(profile) : { members: roster.map(profile) });
    }
    if (init?.method === "POST") {
      sent.push({ path, body: JSON.parse(String(init.body)) });
      if (path.endsWith("/v3/conversations")) return json({ id: "dm-new" });
      return json(sendStatus < 300 ? { id: "sent-1" } : {}, sendStatus);
    }
    throw new Error("Unexpected request: " + url);
  });

  const auth = (scope: "personal" | "channel" | "groupChat", room: string) => ({ current: memberAuth("waka-teams", { orgId, userId, memberId: userId }, {
    teamsConnectionId: connectionId, teamsTenantId: tenant, teamsUserId: sam.id, teamsAadObjectId: sam.aadObjectId,
    teamsConversationType: scope, teamsConversationId: room, teamsReplyToId: scope === "personal" ? "" : "1", teamsServiceUrl: serviceUrl,
  }) });
  // Tools keep approved drafts and history pages in Eve's session state.
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const store = new ContextContainer();
  const session = <T>(run: () => T): T => contextStorage.run(store, run);
  const context = (current: ReturnType<typeof auth>, callId = "call") =>
    ({ session: { id: "session", auth: current, turn: { id: "turn" } }, callId, toolCallId: callId, abortSignal: new AbortController().signal, approval: { id: "approved" } }) as never;
  return { orgId, tenant, connectionId, userId, sam, kim, kimPark, lee, person, groups, rosters, broken, checked, checks: () => checks, sent, graph, auth, session, context, serviceUrl,
    onGraph: (next: typeof answer) => { answer = next; }, failSends: (status: number) => { sendStatus = status; } };
}
type World = Awaited<ReturnType<typeof world>>;

const personal = (w: World) => w.auth("personal", "dm-sam");
const names = (w: World, from: ReturnType<World["auth"]>, query?: string) =>
  w.session(async () => (await interactiveTools.list_teams_rooms.execute({ query }, w.context(from)) as { rooms: { name: string }[] }).rooms.map(room => room.name));

async function approve(w: World, tool: "post_to_teams_room" | "send_teams_dm", input: Record<string, string>, from = personal(w), callId = randomUUID()) {
  const { approval, execute } = interactiveTools[tool] as unknown as {
    approval: { request(input: object): Promise<string | { reason: string }>; prompt(input: object): string }; execute(input: object, ctx: never): Promise<{ ok: boolean; error?: string }>;
  };
  const ctx = w.context(from, callId) as { session: object };
  const decision = await w.session(() => approval.request({ toolInput: input, session: ctx.session, callId }));
  if (typeof decision !== "string") return { denied: decision.reason };
  return { card: w.session(() => approval.prompt({ callId, input })), run: (changed: object = input) => w.session(() => execute(changed, ctx as never)) };
}

test("only places the requester belongs to are listed, and shared conversations reveal less", async t => {
  const w = await world(t);
  assert.deepEqual(await names(w, personal(w)), ["group chat with Kim Lee, Kim Park", "Operations › General", "Sales › Deals", "Sales › General"]);
  assert.deepEqual(await names(w, personal(w), "kim"), ["group chat with Kim Lee, Kim Park"]);
  assert.deepEqual(await names(w, w.auth("channel", sales)), ["Sales › Deals", "Sales › General"], "a channel sees its own team");
  assert.deepEqual(await names(w, w.auth("groupChat", group)), ["group chat with Kim Lee, Kim Park"]);

  w.rosters[sales] = [w.kim];
  assert.deepEqual(await names(w, personal(w), "sales"), [], "leaving a team takes effect at once");
  await trackTeamsRooms({ type: "conversationUpdate", channelId: "msteams", recipient: { id: "bot" }, conversation: { id: group, conversationType: "groupChat" },
    channelData: { tenant: { id: w.tenant } }, membersRemoved: [{ id: "bot" }] });
  assert.deepEqual(await names(w, personal(w)), ["Operations › General"], "a group chat goes when Setall is removed");
  await trackTeamsRooms({ type: "conversationUpdate", channelId: "msteams", recipient: { id: "bot" }, conversation: { id: group, conversationType: "groupChat" },
    channelData: { tenant: { id: w.tenant } }, membersAdded: [{ id: "bot" }] });
  assert.equal((await names(w, personal(w))).length, 2);

  const outside = { current: { ...personal(w).current, attributes: { ...personal(w).current.attributes, teamsExternalFingerprint: "x" } } };
  const evaluate = requireEve("#dynamic/definition.js").dynamicEvaluate(toolset);
  const available = async (auth: object) => Object.keys(await evaluate({ session: { auth } }) ?? {});
  assert.deepEqual(await available(outside), []);
  assert.deepEqual(await available(personal(w)), ["list_teams_rooms", "read_teams_history", "post_to_teams_room", "send_teams_dm"]);
  assert.deepEqual(await available({ current: { ...personal(w).current, attributes: { ...personal(w).current.attributes, scheduledSegmentId: "x" } } }),
    ["list_teams_rooms", "read_teams_history"], "nobody can approve a post during a scheduled run");
});

test("a Teams message the person asked for is sent without a card, and anything else shows one", async t => {
  const w = await world(t);
  const { say, model, states } = scriptedDecisions(t, w.userId);
  say("Post the review time in Sales Deals and tell Kim Park");
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, w.userId));
  const propose = (tool: "post_to_teams_room" | "send_teams_dm", input: Record<string, string>) => {
    const { approval, execute } = interactiveTools[tool] as unknown as {
      approval: { request(input: object): Promise<string>; prompt(input: object): string }; execute(input: object, ctx: object): Promise<{ ok: boolean }>;
    };
    const callId = randomUUID(), ctx = { ...w.context(personal(w), callId) as { session: object; abortSignal: AbortSignal }, approval: undefined };
    return { request: () => w.session(() => approval.request({ ...ctx, toolInput: input, callId })), card: () => w.session(() => approval.prompt({ callId, input })),
      run: () => w.session(() => execute(input, ctx)) };
  };
  const post = propose("post_to_teams_room", { room: "sales > deals", text: "Review at 3." });
  assert.equal(await post.request(), "approved");
  assert.match(states[0], /Action: post_to_teams_room\n[^]*Reaches: colleagues in 1 internal Teams conversation\nInput: \{"to":"Sales › Deals","text":"Review at 3."\}/);
  assert.equal((await post.run()).ok, true);
  const dm = propose("send_teams_dm", { recipient: "Kim Park", text: "Review at 3." });
  assert.equal(await dm.request(), "approved");
  assert.equal((await dm.run()).ok, true);
  assert.equal(states.length, 2);
  assert.equal(w.sent.filter(({ path }) => path.endsWith("/activities")).length, 2);
  model.asked = 0.64;
  const extra = propose("send_teams_dm", { recipient: "Kim Park", text: "Bring the budget too." });
  assert.equal(await extra.request(), "user-approval");
  assert.ok(extra.card().endsWith("\n\n" + reasonCopy.unrequested.en));
  await assert.rejects(extra.run(), /approval/);
});

test("a post goes to the approved place with the sender's name, and same-named channels are asked about", async t => {
  const w = await world(t);
  const same = await approve(w, "post_to_teams_room", { room: "general", text: "Hello" });
  assert.match(same.denied!, /Several places match: Operations › General; Sales › General/);
  for (const room of ["HR › General", "Board", "Sales › Board", hr, board, foreign, mixed]) {
    const { denied } = await approve(w, "post_to_teams_room", { room, text: "Hello" });
    assert.match(denied!, /^No Teams channel or group chat with that name is available.*list_teams_rooms/, room);
  }
  assert.match((await approve(w, "post_to_teams_room", { room: "Operations › General", text: "Hi" }, w.auth("channel", sales))).denied!, /Only standard channels of this Teams team/);
  assert.equal(w.sent.length, 0);

  const post = await approve(w, "post_to_teams_room", { room: "sales > deals", text: "Pipeline review at 3." });
  assert.equal(post.card, "Post to Sales › Deals in Teams?\nPipeline review at 3.\n\n_From Sam Ortiz via Setall_");
  await assert.rejects(post.run!({ room: "sales > deals", text: "Something else" }), /changed/);
  assert.deepEqual(await post.run!(), { ok: true, status: "sent", to: "Sales › Deals" });
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0]!.path.endsWith(`/v3/conversations/${deals}/activities`), true, "a new post, not a reply");
  assert.equal(w.sent[0]!.body.text, "Pipeline review at 3.\n\n_From Sam Ortiz via Setall_");

  // Access is checked again after the click.
  const late = await approve(w, "post_to_teams_room", { room: "Deals", text: "Late" });
  w.rosters[deals] = [w.kim];
  await assert.rejects(late.run!(), /available/);
  assert.equal(w.sent.length, 1);

  const chat = await approve(w, "post_to_teams_room", { room: group, text: "Hi both" });
  assert.match(chat.card!, /^Post to group chat with Kim Lee, Kim Park in Teams\?/);
  w.failSends(502);
  assert.equal((await chat.run!()).error, "teams_send_failed");
  assert.equal(w.sent.length, 2, "an uncertain post is not repeated");
});

test("the card always names one identifiable place", async t => {
  const w = await world(t);
  await names(w, personal(w)); // Records each channel's team, as a message from the channel does.
  const here = await approve(w, "post_to_teams_room", { room: "current", text: "Hi" }, w.auth("channel", sales));
  assert.match(here.card!, /^Post to Sales › General in Teams\?/, "the card is read in a private chat");

  const twin = "19:twin@thread.v2";
  w.rosters[twin] = w.rosters[group]!;
  await rememberTeamsRoom(w.connectionId, twin, {}, "groupChat");
  for (const room of ["group chat with Kim Lee, Kim Park", group, twin]) {
    assert.match((await approve(w, "post_to_teams_room", { room, text: "Hi" })).denied!, /^More than one place is called group chat with Kim Lee, Kim Park/, room);
  }
  assert.ok((await approve(w, "post_to_teams_room", { room: "current", text: "Hi" }, w.auth("groupChat", twin))).card);

  // Chats that differ only after the fourth name are different places.
  const many = ["Ana", "Ben", "Cleo", "Dan"].map(name => w.person(name));
  w.rosters[group] = [w.sam, ...many, w.kim];
  w.rosters[twin] = [w.sam, ...many, w.lee];
  assert.match((await approve(w, "post_to_teams_room", { room: "group chat with Ana, Ben, Cleo, Dan +1", text: "Hi" })).denied!,
    /Several places match: group chat with Ana, Ben, Cleo, Dan, Kim Lee; group chat with Ana, Ben, Cleo, Dan, Lee Moss/);
  assert.match((await approve(w, "post_to_teams_room", { room: twin, text: "Hi" })).card!, /^Post to group chat with Ana, Ben, Cleo, Dan, Lee Moss in Teams\?/);

  const long = (await approve(w, "post_to_teams_room", { room: "Deals", text: "a".repeat(4000) })).card!;
  assert.match(long, /a…\nOnly the first 3000 of 40\d\d characters are shown\.$/);
});

test("every recorded group chat is checked, and an unanswered check is not a missing place", async t => {
  const w = await world(t);
  for (let i = 0; i < 45; i++) await rememberTeamsRoom(w.connectionId, `19:other-${i}@thread.v2`, {}, "groupChat");
  assert.equal((await names(w, personal(w))).length, 4);
  assert.equal([...w.checked].filter(id => id.startsWith("19:other-")).length, 45);

  const post = await approve(w, "post_to_teams_room", { room: "Deals", text: "Hi" });
  w.broken.add(foreign);
  const list = await w.session(async () => await interactiveTools.list_teams_rooms.execute({}, w.context(personal(w))) as { rooms: object[]; incomplete?: string });
  assert.equal(list.rooms.length, 4);
  assert.match(list.incomplete!, /may be missing/);
  assert.match((await approve(w, "post_to_teams_room", { room: "Deals", text: "Hi" })).denied!, /did not answer/, "another place could have the same name");
  assert.match((await approve(w, "send_teams_dm", { recipient: "Nobody Here", text: "Hi" })).denied!, /did not answer/);
  await assert.rejects(read(w, { room: "Kim's group" }), /did not answer/);
  assert.deepEqual((await read(w, { room: "Deals" })).messages, []);

  w.checked.clear();
  assert.equal((await post.run!()).ok, true, "an approved post depends only on its own place");
  assert.deepEqual([...w.checked].filter(id => id.endsWith("@thread.v2") || id === ops), []);
});

test("a private message needs one clear recipient who shares a place with the requester", async t => {
  const w = await world(t);
  assert.match((await approve(w, "send_teams_dm", { recipient: "Kim", text: "Hi" })).denied!, /Several people match: Kim Lee .*Kim Park/);
  assert.match((await approve(w, "send_teams_dm", { recipient: "Lee Moss", text: "Hi" }, w.auth("channel", sales))).denied!, /Nobody with that name is in this conversation/);
  assert.match((await approve(w, "send_teams_dm", { recipient: "Pat Guest", text: "Hi" })).denied!, /No colleague/);

  const dm = await approve(w, "send_teams_dm", { recipient: w.kim.email.toUpperCase(), text: "请看一下合同" });
  assert.equal(dm.card, `给 Kim Lee 发送 Teams 私信吗？\n收件人：Kim Lee (${w.kim.email})\n请看一下合同\n\n_由 Sam Ortiz 通过 Setall 发送_`);
  assert.deepEqual(await dm.run!(), { ok: true, status: "sent", to: "Kim Lee" });
  assert.deepEqual(w.sent.map(item => item.path.split("/v3/")[1]), ["conversations", "conversations/dm-new/activities"]);
  assert.deepEqual(w.sent[0]!.body.members, [{ id: w.kim.id }]);
});

const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T09:00:00Z`;
const message = (id: number, content: string, extra: object = {}) => ({ id: String(id), messageType: "message", createdDateTime: at(id), deletedDateTime: null,
  from: { user: { id: randomUUID(), displayName: "Kim Lee" } }, body: { contentType: "html", content }, attachments: [], ...extra });
type History = { messages: { id: string; text: string; replies?: { text: string }[] }[]; olderCursor?: string };
const read = (w: World, input: object, from = personal(w)) => w.session(async () => await interactiveTools.read_teams_history.execute(input, w.context(from)) as History);

test("channel history reads the verified channel, its replies and one thread", async t => {
  const w = await world(t);
  w.onGraph(path => path.endsWith("/replies") ? { body: { value: [message(3, "Second reply")] } }
    : path.endsWith("/messages/2") ? { body: message(2, "Root") }
    : { body: { value: [
        { ...message(2, "<p>Budget is <b>40k</b>&nbsp;&amp; rising</p>"), replies: [message(4, "Later"), message(3, "First")] },
        message(1, "gone", { deletedDateTime: at(2) }), { ...message(1, "<systemEventMessage/>"), messageType: "unknownFutureValue" },
      ] } });
  const history = await read(w, { room: "Deals" });
  assert.equal(w.graph[0]!.path, `/v1.0/teams/${w.groups[sales]}/channels/${deals}/messages`);
  assert.deepEqual(history.messages.map(m => [m.text, m.replies?.map(r => r.text)]), [["Budget is 40k & rising", ["First", "Later"]]]);
  assert.deepEqual((await read(w, { room: "Deals", thread: "2" })).messages.map(m => m.text), ["Root", "Second reply"]);
  assert.deepEqual((await read(w, {}, w.auth("channel", sales))).messages.length, 1, "the current channel needs no name");

  const before = w.graph.length;
  for (const room of ["HR › General", "Board", hr, foreign, mixed]) await assert.rejects(read(w, { room }), /available/);
  await assert.rejects(read(w, { room: "Operations › General" }, w.auth("channel", sales)), /this Teams team/);
  await assert.rejects(read(w, {}), /Say which/);
  assert.equal(w.graph.length, before, "nothing is requested for a place that is not available");
  w.onGraph(() => ({ status: 403 }));
  await assert.rejects(read(w, { room: "Deals" }), /has not granted Setall message access/);
});

test("group chat history stops where Teams stopped sharing it with the reader", async t => {
  const w = await world(t);
  const joined = (id: number, who: string, since: string) => ({ ...message(id, ""), messageType: "systemEventMessage", from: null,
    eventDetail: { "@odata.type": "#microsoft.graph.membersAddedEventMessageDetail", visibleHistoryStartDateTime: since, members: [{ id: who }] } });
  const next = `https://graph.microsoft.com/v1.0/chats/${foreign}/messages?$top=2&$skiptoken=abc`;
  const pages = { first: [message(20, "New"), joined(15, w.sam.aadObjectId, at(12)), message(14, "Before joining, shared")], second: [message(12, "Shared"), message(11, "Not shared")] };
  w.onGraph((path, query) => query.has("$skiptoken") ? { body: { value: pages.second, "@odata.nextLink": next } } : { body: { value: pages.first, "@odata.nextLink": next } });
  const first = await read(w, { room: group });
  assert.deepEqual(first.messages.map(m => m.text), ["New", "Before joining, shared"]);
  const second = await read(w, { cursor: first.olderCursor });
  assert.deepEqual(second.messages.map(m => m.text), ["Shared"]);
  assert.equal(second.olderCursor, undefined);
  const before = w.checks();
  await read(w, {}, w.auth("groupChat", group));
  assert.equal(w.checks() - before, 2, "the current room is checked once: the sender, then the member list");
  assert.deepEqual(w.graph.map(item => item.path), Array(3).fill(`/v1.0/chats/${group}/messages`), "a link never changes the room");
  await assert.rejects(read(w, { cursor: "page-99" }), /no longer available/);

  // Everyone in the group sees an answer there, so someone else's join counts too.
  pages.first = [message(20, "New"), joined(18, w.kimPark.aadObjectId, at(18)), message(14, "Older")];
  assert.deepEqual((await read(w, {}, w.auth("groupChat", group))).messages.map(m => m.text), ["New"]);
  assert.deepEqual((await read(w, { room: group })).messages.map(m => m.text), ["New", "Older"]);
});

test("message text is readable without markup", () => {
  assert.equal(teamsMessageText('<at id="0">Setall</at>QA-266, <at id="1">Sam</at>.'), "@Setall QA-266, @Sam.");
  assert.equal(teamsMessageText('<p>Hi <at id="0">Setall</at> <emoji alt="👍"></emoji></p><ul><li>one</li><li>two &#39;x&#39; &unknown;</li></ul><img src="x">'),
    "Hi @Setall 👍\n- one\n- two 'x' &unknown;\n[image]");
});

test("a Teams reply names the channel and the current thread", async t => {
  const w = await world(t);
  await names(w, personal(w)); // Bind the host team as a signed channel activity would.
  const session = { auth: w.auth("channel", deals) };
  const tools = await w.session(() => reminderTools({ session, now: new Date(), turn: { id: "turn" }, memo: (_key: unknown, run: () => unknown) => run() } as never));
  const card = tools?.schedule_task.approval;
  assert.ok(card && "request" in card && typeof card.request === "function" && card.prompt);
  const input = { kind: "weekly", time: "09:00", weekdays: [1], title: "Sales", instruction: "Report sales." };
  assert.equal(await w.session(() => card.request({ toolInput: input, session } as never)), "not-applicable");
  assert.match(card.prompt({ input } as never), /First run: .*09:00.*UTC.*\nDestination: Microsoft Teams · Sales › Deals \(this thread\)/);
});

test("an internal Teams schedule checks the named place, and a guest blocks execution after the check", async t => {
  const w = await world(t);
  // The decision includes the current minute. Keep it the same from request to execution.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { model, say, states } = scriptedDecisions(t, w.userId);
  const ctx = { ...w.context(personal(w)) as { session: object; abortSignal: AbortSignal }, approval: undefined };
  const tools = await w.session(() => reminderTools({ ...ctx, now: new Date(), memo: (_key: unknown, run: () => unknown) => run() } as never));
  assert.ok(tools);
  const input = { kind: "weekly", time: "09:00", weekdays: [1], title: "Pipeline", instruction: "Report sales.", teamsRoom: "Deals" };
  const propose = () => approvalCard(tools.schedule_task, input, ctx);
  say("Post the pipeline in Sales › Deals every Monday at 9");
  await w.session(async () => {
    model.asked = 0;
    const ask = propose();
    assert.equal(await ask.request(), "user-approval");
    assert.ok(ask.prompt().endsWith(reasonCopy.unrequested.en));
    await assert.rejects(ask.unapproved, /approval/);
    model.asked = 1;
    const first = propose();
    assert.equal(await first.request(), "approved");
    assert.match(states[1], /Reaches: internal Teams channel Sales › Deals/);
    const { id } = (await first.unapproved()).task as { id: string };
    const edit = () => approvalCard(tools.update_scheduled_task, { id, instruction: "Report open deals" }, ctx);
    const run = () => approvalCard(tools.run_scheduled_task!, { id }, ctx);
    assert.equal(await edit().request(), "approved");
    assert.equal(await run().request(), "approved");
    const later = propose();
    assert.equal(await later.request(), "approved");
    w.rosters[deals] = w.rosters[mixed];
    await assert.rejects(later.unapproved, /available|checked/);
    assert.equal(await edit().request(), "user-approval");
    assert.equal(await run().request(), "user-approval");
    assert.equal(states.length, 5, "saved rooms with a guest never reach the check");
  });
});

test("a team task can post to a named Teams place on each run", async t => {
  const w = await world(t);
  const tools = await w.session(() => reminderTools({ session: { auth: personal(w) }, now: new Date(), turn: { id: "turn" }, memo: (_key: unknown, run: () => unknown) => run() } as never));
  assert.ok(tools);
  const { approval, execute } = tools.schedule_task as unknown as {
    approval: { request(input: object): Promise<string | { reason: string }>; prompt(input: object): string }; execute(input: object, ctx: never): Promise<{ task: { visibility: string; destination: string } }>;
  };
  const task = { kind: "weekly", time: "09:00", weekdays: [1], title: "Pipeline summary", instruction: "Summarize the pipeline.", teamsRoom: "Deals" };
  const ctx = w.context(personal(w), "task") as { session: object };
  const request = (input: object) => w.session(() => approval.request({ toolInput: input, session: ctx.session, callId: "task" }));
  assert.match((await request({ ...task, teamsRoom: "General" }) as { reason: string }).reason, /Several places match/);
  assert.match((await request({ ...task, teamsRoom: "HR › General" }) as { reason: string }).reason, /available/);
  assert.equal(await request(task), "user-approval");
  assert.match(w.session(() => approval.prompt({ callId: "task", input: task })), /Destination: Microsoft Teams · Sales › Deals \(new Teams message on each run\)/);
  const { task: saved } = await w.session(() => execute(task, ctx as never));
  assert.deepEqual([saved.visibility, saved.destination], ["org", "Microsoft Teams · Sales › Deals (new Teams message on each run)"]);
  const row = await db.query.chat.findFirst({ where: { organizationId: w.orgId, platform: "teams" } });
  const target = readTeamsDestination(row!.channelId)!;
  const { reminderRoom } = await import("./reminder-room");
  const shown = (chatType: string) => w.session(() => reminderRoom(w.orgId, row!, { platform: "teams", channelId: group, chatType }));
  assert.equal((await shown("p2p"))?.name, "Sales › Deals");
  assert.equal((await shown("group"))?.name, undefined, "others in a group chat may not belong to that team");
  assert.deepEqual([target.room, target.fields.teamsReplyToId, target.chatType, row!.threadRootId], [deals, "", "group", w.userId]);
  // Only a claimed scheduled run may post without replying to something.
  assert.equal(teamsDestination(target.fields), null);
  assert.ok(teamsDestination({ ...target.fields, scheduledSegmentId: "segment" }));
});
