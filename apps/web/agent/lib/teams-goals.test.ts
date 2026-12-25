import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { changeGoal, db, parseWebThreadId, startGoal, tables, webConversationThreadId, webThreadId, type GoalActor } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import { emptySessionView, foldEvents } from "eve/events";
import type { DynamicContext, ToolContext } from "eve/tools";

import { changeGoalForMember, listGoalsForMember, getGoalForMember } from "../../lib/api/goals-api";
import { goalAccountsNotice, goalCardCopy } from "@waka/protocol/goal-plan";
import { LOCALES } from "../../lib/locale";
import dynamicGoal, { goal } from "../tools/goal";
import { approvalCard } from "./approval-fixture";
import { goalView, notifyWebGoal, pauseGoalWithNotice, postGoalPaused, trackGoalApproval } from "./goals";
import { microsoftAccountId, teamsMembership } from "./teams-member";
import { scopes, teamsWorkspace } from "./teams-room-fixture";
import { memberAuth } from "./whatsapp-auth";

// Chat SDK exports only its import condition, even when tsx loads the channel as CommonJS.
const hook = registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
      return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
    }
  },
});
const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
after(async () => { hook.deregister(); await db.$client.end(); });

type Scope = (typeof scopes)[number];
const plan = { title: "Orders", doneWhen: "Every order is counted", plan: ["Count the orders"], capCredits: 1000 };
const readers = /Everyone in the channel or group chat can read what I find\./;
const link = (f: { orgId: string }, id: string) => `https://example.test/goals/${id}?org=${f.orgId}`;
const places: Record<Scope, string> = {
  personal: "/emea/v3/conversations/personal/activities",
  groupChat: "/emea/v3/conversations/groupChat/activities/root",
  channel: "/emea/v3/conversations/channel;messageid=root/activities/root",
};

async function goalsWorkspace(t: TestContext) {
  const f = await teamsWorkspace(t);
  const { orgId, userId, memberId } = f;
  Object.assign(process.env, { WAKA_FLAG_WEB_GOALS: orgId, WAKA_FLAG_SLACK_GOALS: "off", WAKA_BILLING: "1", WAKA_CREDIT_USD: "0.0025",
    TEAMS_SIGN_IN: "", BETTER_AUTH_SECRET: "local-test-secret-at-least-32-chars", RESEND_API_KEY: "fixture", RESEND_EMAIL_DOMAIN: "example.test" });
  const emails: string[] = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) !== "https://api.resend.com/emails") return fetch(input, init);
    emails.push(JSON.parse(String(init!.body)).subject);
    return Response.json({ id: randomUUID() });
  });
  const offered = async (ctx: DynamicContext) => Object.keys(await dynamicEvaluate(dynamicGoal)(ctx) ?? {}).includes("goal");
  async function start(ctx: ToolContext, input: Record<string, unknown> = {}) {
    const card = approvalCard(goal, { action: "start", ...plan, ...input }, ctx);
    const prompt = await card.approve();
    return { prompt, started: await card.execute() as { id: string; path: string } };
  }
  const call = (ctx: ToolContext, input: Record<string, unknown>) => approvalCard(goal, input, ctx).unapproved();
  const read = async (ctx: ToolContext, input = {}) => await call(ctx, { action: "read", ...input }) as
    { goals: { title: string; path: string; status: string; progress?: string; waitingFor?: string }[]; accounts?: { label?: string }[] };
  const stored = async (id: string) => (await db.query.reminder.findFirst({ where: { id }, with: { chat: true } }))!;
  const postTo = async (id: string) => ((await stored(id)).board as { postTo?: string }).postTo;
  /** A turn in the goal's own web conversation, where its checks and its owner's answers run. */
  async function onPage(id: string) {
    const ctx = f.makeContext("CPUBLIC"), threadId = (await stored(id)).chat!.channelId;
    const current = memberAuth("waka-web", f, { webThreadId: threadId });
    ctx.session.auth = { current, initiator: current } as never;
    const actor: GoalActor = { app: "web", organizationId: orgId, userId, memberId, threadId };
    const update = (waitingFor?: string) => call(ctx as never, { action: "update", plan: [{ step: "Count the orders", done: false }], progress: "Counting", waitingFor });
    const finish = (result = "Total: 12") => call(ctx as never, { action: "finish", result });
    const look = () => db.insert(tables.chatStateCache).values({ keyPrefix: "web", cacheKey: `present:${threadId}`, value: "true", expiresAt: new Date(Date.now() + 60_000) });
    /** The card that waits in this conversation as the goal hook sees it, or its answer when empty. */
    const waits = async (prompt: string) => {
      const facts = [{ type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
        { type: "interaction.opened", data: { interactionId: "card", subject: { turnId: "turn" }, request: { kind: "approval", prompt } } },
        ...(prompt ? [] : [{ type: "interaction.settled", data: { interactionId: "card", outcome: "accepted" } }])];
      await trackGoalApproval(ctx.session.auth, foldEvents(emptySessionView(), facts.map((event, line) => ({
        ...event, meta: { position: { line, index: 0 }, at: new Date(line * 1000).toISOString(), endOfLine: true },
      })) as never), "card");
    };
    return { ctx: ctx as unknown as ToolContext, actor, threadId, update, finish, look, waits };
  }
  t.after(async () => {
    await db.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix='web' AND position(${memberId} in list_key)>0`);
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix='web' AND position(${memberId} in cache_key)>0`);
  });
  return { ...f, emails, offered, start, call, read, stored, postTo, onPage };
}

async function mailbox({ orgId, userId, memberId }: { orgId: string; userId: string; memberId: string }, ownerMemberId: string | null = memberId) {
  const id = randomUUID();
  await db.insert(tables.connection).values({ id, organizationId: orgId, connectedByUserId: userId, providerConfigId: "pc", remoteUserId: userId,
    remoteProjectId: "project", status: "active", provider: "gmail", accountLabel: ownerMemberId ? "Private mailbox" : "Team mailbox", ownerMemberId, connectedAccountId: id });
  return id;
}

for (const scope of scopes) test("a goal approved in a Teams " + scope + " chat is the member's own web goal", async t => {
  const f = await goalsWorkspace(t);
  const connectionId = await mailbox(f);
  const ctx = f.context(scope);
  assert.ok(await f.offered(ctx));
  const { prompt, started } = await f.start(ctx, { connectionIds: [connectionId] });
  assert.ok(prompt.includes(goalAccountsNotice.en));
  assert.match(prompt, /gmail · Private mailbox/);
  assert.equal(readers.test(prompt), scope !== "personal");
  assert.equal(started.path, link(f, started.id));

  const row = await f.stored(started.id);
  assert.equal(row.chat?.platform, "web");
  assert.equal(row.chat.threadRootId, f.memberId);
  assert.equal(parseWebThreadId(row.chat.channelId)?.memberId, f.memberId);
  assert.notEqual(row.chat.channelId, webThreadId(f.memberId), "a conversation of its own");
  assert.equal(row.createdByUserId, f.userId);
  assert.equal(row.status, "active");
  assert.equal(row.visibility, "personal");
  assert.ok(row.nextRunAt, "the first check is scheduled");
  const grants = await db.query.chatStateCache.findFirst({ where: { keyPrefix: "web",
    cacheKey: `goal-grants:${row.id}:${f.userId}:${row.chat.channelId}` } });
  assert.equal(JSON.parse(grants!.value).length, 1, "the first check receives the approved account");
});

test("only current members in verified internal Teams chats are offered goals, and the start checks again", async t => {
  const f = await goalsWorkspace(t);
  const room = f.context("channel");
  const waiting = approvalCard(goal, { action: "start", ...plan }, room);
  await waiting.approve();
  f.state.mode = "guest";
  assert.equal(await f.offered(f.context("channel")), false, "a guest in the room");
  assert.equal(await f.offered(f.context("groupChat")), false);
  assert.ok(await f.offered(f.context("personal")));
  await assert.rejects(waiting.execute(), /verified/, "a guest who joined while the card waited");
  assert.match(await approvalCard(goal, { action: "start", ...plan }, room).denial(), /verified/);
  f.state.mode = "ok";
  assert.equal(await f.offered(f.context("channel", { teamsExternalFingerprint: "external" })), false, "an external room");

  process.env.WAKA_FLAG_WEB_GOALS = "off";
  process.env.WAKA_FLAG_SLACK_GOALS = f.orgId;
  assert.equal(await f.offered(f.context("personal")), false, "the switch for web goals is the only one");
  assert.match(await approvalCard(goal, { action: "start", ...plan }, f.context("personal")).denial(), /disabled/);
  process.env.WAKA_FLAG_WEB_GOALS = f.orgId;
  assert.ok(await f.offered(f.context("personal")));

  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  for (const scope of scopes) assert.equal(await f.offered(f.context(scope)), false, "removed from the team");
});

test("a person who cannot sign in on the web starts no goal, because nobody could answer or stop it", async t => {
  const f = await goalsWorkspace(t);
  await f.teamsOnly();
  const ctx = f.context("personal");
  assert.ok(await f.offered(ctx), "the tools depend on the chat, not on the speaker");
  assert.match(await approvalCard(goal, { action: "start", ...plan }, ctx).denial(), /no web login/);
  process.env.TEAMS_SIGN_IN = "1";
  await f.start(ctx);
});

test("a room reads only the person's goals that report there, and leaves every decision to the goal page", async t => {
  const f = await goalsWorkspace(t);
  await mailbox(f);
  await mailbox(f, null);
  const channel = await f.start(f.context("channel"), { title: "Channel goal" });
  const group = await f.start(f.context("groupChat"), { title: "Group goal" });
  const direct = await f.start(f.context("personal"), { title: "Private goal" });
  const ended = await f.start(f.context("channel"), { title: "Ended goal" });
  await (await f.onPage(ended.started.id)).finish();
  const colleague = await makeTestUser(), threadId = webConversationThreadId(`m-${f.orgId}-${colleague}`, "goal-" + randomUUID());
  t.after(() => dropTestUsers([colleague]));
  await makeTestMember(f.orgId, colleague);
  await startGoal({ app: "web", organizationId: f.orgId, userId: colleague, memberId: `m-${f.orgId}-${colleague}`, threadId, postTo: await f.postTo(channel.started.id) },
    { title: "Colleague's goal", instruction: "Count", plan: ["Count"], capMicros: BigInt(1000) });
  await startGoal({ app: "web", organizationId: f.orgId, userId: f.userId, memberId: f.memberId, threadId: webConversationThreadId(f.memberId, "goal-" + randomUUID()) },
    { title: "Web goal", instruction: "Count", plan: ["Count"], capMicros: BigInt(1000) });
  await (await f.onPage(channel.started.id)).update("Which store?");

  const inRoom = await f.read(f.context("channel"), { service: "gmail" });
  assert.deepEqual(inRoom.goals, [{ title: "Channel goal", status: "active", path: channel.started.path, progress: "Counting", waitingFor: "Which store?" }]);
  assert.deepEqual(inRoom.accounts!.map(account => account.label).sort(), ["Team mailbox", undefined], "no personal label, as in a Slack channel");
  assert.deepEqual((await f.read(f.context("channel", { teamsConversationId: "channel;messageid=other", teamsReplyToId: "other" }))).goals.map(item => item.title),
    ["Channel goal"], "every thread of a channel has the same readers");
  assert.deepEqual((await f.read(f.context("groupChat"))).goals.map(item => item.title), ["Group goal"]);
  const alone = await f.read(f.context("personal"), { service: "gmail" });
  assert.deepEqual(alone.goals.map(item => item.title).sort(), ["Channel goal", "Group goal", "Private goal", "Web goal"]);
  assert.deepEqual(alone.accounts!.map(account => account.label).sort(), ["Private mailbox", "Team mailbox"]);
  assert.doesNotMatch(JSON.stringify([inRoom, alone]), /postTo|teamsUserId/);

  for (const input of [{ action: "pause" }, { action: "stop" }, { action: "cap", capCredits: 5000 }, { action: "check", at: new Date(Date.now() + 3600_000).toISOString() }]) {
    const refused = await f.call(f.context("personal"), input) as { error: string; goals: { path: string }[] };
    assert.match(refused.error, /goal page/);
    assert.ok(refused.goals.some(item => item.path === direct.started.path));
  }
  assert.equal((await f.stored(group.started.id)).status, "active");
});

for (const scope of scopes) test("a goal from a Teams " + scope + " chat asks its owner in private and posts its result where it started", async t => {
  const f = await goalsWorkspace(t);
  const { started: { id } } = await f.start(f.context(scope));
  const page = await f.onPage(id);
  const said = () => f.state.posts.splice(0);

  await page.update("Which store?");
  await page.update("Which store, north or south?");
  assert.deepEqual(said(), [{ path: places.personal, text: `The goal **Orders** needs your answer on its page.\n\nWhich store?\n\n[Open goal](${link(f, id)})` }]);
  await page.update();
  await page.waits("Send the email to Anna?\nSubject: Orders");
  assert.deepEqual(said(), [{ path: places.personal, text: `The goal **Orders** needs your approval on its page.\n\nSend the email to Anna?\n\n[Open goal](${link(f, id)})` }]);
  await db.update(tables.reminder).set({ capMicros: BigInt(1000) }).where(eq(tables.reminder.id, id));
  for (const [reason, words] of [["cap", "reached its credit cap and is paused. You can raise the cap on its page."],
    ["credits", "is paused because your team is out of credits. After an admin adds credits, resume it on its page."]] as const) {
    await pauseGoalWithNotice(f.orgId, id, reason);
    assert.deepEqual(said(), [{ path: places.personal, text: `The goal **Orders** ${words}\n\n[Open goal](${link(f, id)})` }]);
    await pauseGoalWithNotice(f.orgId, id, reason);
    assert.deepEqual(said(), [], "only the pause that takes effect");
    await changeGoal(page.actor, id, { action: "resume" });
  }
  assert.equal(f.emails.length, 4, "the email keeps its own rules");

  await page.look();
  await page.waits("");
  await page.update();
  await page.update("What day?");
  await postGoalPaused(id, "asked");
  assert.deepEqual(said(), [], "the owner just looked at the page");
  process.env.WAKA_FLAG_WEB_GOALS = "off";
  await page.finish("**Total: 12**\n\n- North: 5\n- South: 7");
  assert.deepEqual(said(), [{ path: places[scope], text: `The goal **Orders** is done.\n\n**Total: 12**\n\n- North: 5\n- South: 7\n\n[Open goal](${link(f, id)})` }]);
  assert.equal(f.emails.length, 4);
  const cached = await db.query.chatStateCache.findMany({ where: { keyPrefix: "openwaka:teams-history:" + f.orgId, value: "1" } });
  assert.equal(cached.length, scope === "personal" ? 0 : 1, "people can answer the result in the room without a mention");
});

test("a result never enters a room that is no longer allowed, and a goal ends whatever Teams does", async t => {
  const f = await goalsWorkspace(t);
  const begin = async (scope: Scope) => f.onPage((await f.start(f.context(scope))).started.id);
  const [joined, removed, refused, silent] = [await begin("channel"), await begin("groupChat"), await begin("channel"), await begin("groupChat")];
  f.state.mode = "guest";
  await joined.finish("Joined");
  assert.deepEqual(f.state.posts.map(post => [post.path, /did not post this where the goal started.*\n\nJoined/.test(post.text)]), [[places.personal, true]], "a guest joined");
  f.state.posts.length = 0;
  f.state.mode = "ok";

  const members = t.mock.method(teamsMembership, "channelMembers", async () => null);
  const other = await begin("groupChat");
  members.mock.restore();
  await db.update(tables.teamsConnection).set({ teamsTenantId: randomUUID() }).where(eq(tables.teamsConnection.organizationId, f.orgId));
  await other.finish();
  assert.deepEqual(f.state.posts, [], "Teams was disconnected");
  await db.update(tables.teamsConnection).set({ teamsTenantId: f.context("personal").session.auth.current!.attributes.teamsTenantId as string })
    .where(eq(tables.teamsConnection.organizationId, f.orgId));

  f.state.mode = "denied";
  await refused.finish();
  const timeout = AbortSignal.timeout;
  const limit = t.mock.method(AbortSignal, "timeout", (ms: number) => timeout.call(AbortSignal, Math.min(ms, 100)));
  f.state.mode = "hang";
  await silent.finish();
  limit.mock.restore();
  assert.deepEqual(f.state.posts, []);
  for (const page of [joined, other, refused, silent]) {
    const row = await db.query.reminder.findFirst({ where: { chat: { channelId: page.threadId } } });
    assert.equal(row?.status, "completed");
  }

  f.state.mode = "ok";
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  const row = await db.query.reminder.findFirst({ where: { chat: { channelId: removed.threadId } } });
  await notifyWebGoal(row!.id, "finished");
  assert.deepEqual(f.state.posts, [], "the owner left the team");
});

test("a goal keeps its Teams place through every change, and no API returns it", async t => {
  const f = await goalsWorkspace(t);
  const { started: { id } } = await f.start(f.context("channel"));
  const place = await f.postTo(id);
  assert.match(place!, /"teamsConversationId":"channel;messageid=root"/);
  assert.doesNotMatch(place!, /https:/, "never a service address");
  const page = await f.onPage(id);
  const actor = { organizationId: f.orgId, userId: f.userId, role: "admin" } as Parameters<typeof getGoalForMember>[0];
  const hidden = async () => assert.doesNotMatch(JSON.stringify([await listGoalsForMember(actor), await getGoalForMember(actor, id),
    await goalView(await f.stored(id) as never)]), /postTo|teamsUserId|channel;messageid/);
  await page.update("Which store?");
  assert.equal(await f.postTo(id), place);
  await page.waits("Send the email?");
  assert.equal(await f.postTo(id), place);
  await hidden();
  await page.finish();
  assert.equal(await f.postTo(id), place);
  await hidden();
});

test("after a handover the result still goes to the room only if the new owner is in it, and never to the old owner's chat", async t => {
  const f = await goalsWorkspace(t);
  const colleague = await makeTestUser(), memberId = `m-${f.orgId}-${colleague}`;
  t.after(() => dropTestUsers([colleague]));
  await makeTestMember(f.orgId, colleague);
  await db.insert(tables.account).values({ id: randomUUID(), userId: colleague, providerId: "microsoft", accountId: microsoftAccountId(f.tenant, f.peer.aadObjectId), updatedAt: new Date() });
  const owner = { organizationId: f.orgId, userId: f.userId, role: "member" } as Parameters<typeof changeGoalForMember>[0];
  /** `meanwhile`: what changes in Teams before the colleague accepts. */
  async function handOver(scope: Scope, meanwhile: Partial<typeof f.state> = {}) {
    Object.assign(f.state, { mode: "ok", alone: false, gone: false });
    const { started: { id } } = await f.start(f.context(scope));
    for (const change of [{ action: "people", memberIds: [memberId] }, { action: "offer", memberId }]) assert.ok((await changeGoalForMember(owner, id, change)).ok);
    Object.assign(f.state, meanwhile, { lookups: 0 });
    const accepted = await changeGoalForMember({ ...owner, userId: colleague }, id, { action: "accept" });
    assert.ok(accepted.ok && accepted.goalId);
    const { chat } = await f.stored(accepted.goalId), { lookups } = f.state;
    f.state.posts.length = 0;
    return { lookups, place: await f.postTo(accepted.goalId), finish: () => changeGoal({ app: "web", organizationId: f.orgId, userId: colleague, memberId, threadId: chat!.channelId },
      accepted.goalId!, { action: "finish", result: "Total: 12" }).then(() => notifyWebGoal(accepted.goalId!, "finished")) };
  }
  for (const scope of ["groupChat", "channel"] as const) for (const gone of [false, true]) {
    // Whoever left the company is usually gone from the room too.
    const goal = await handOver(scope, { gone });
    assert.partialDeepStrictEqual(JSON.parse(goal.place!), { teamsUserId: "peer", teamsAadObjectId: f.peer.aadObjectId, teamsConversationType: scope });
    assert.doesNotMatch(goal.place!, /sender/);
    await goal.finish();
    assert.deepEqual(f.state.posts.map(post => post.path), [places[scope]]);
  }
  const direct = await handOver("personal");
  assert.deepEqual([direct.place, direct.lookups], [undefined, 0], "a private chat stays with the old owner, and Teams is not asked about it");
  await direct.finish();
  for (const scope of ["groupChat", "channel"] as const) {
    assert.equal((await handOver(scope, { alone: true })).place, undefined, "not in the room now");
    assert.equal((await handOver(scope, { mode: "denied" })).place, undefined, "Teams does not say");
  }
  assert.deepEqual(f.state.posts, []);
});

test("later cards of a goal that reports to a room name its readers, and its checks know them too", async t => {
  const f = await goalsWorkspace(t);
  const connectionId = await mailbox(f);
  for (const scope of scopes) {
    const { ctx, actor } = await f.onPage((await f.start(f.context(scope))).started.id);
    const [authorize, watch] = [{ action: "authorize", connectionId }, { action: "watch", webhook: "Orders", match: { kind: ["order"] } }]
      .map(input => approvalCard(goal, input, ctx));
    await contextStorage.run(new ContextContainer(), async () => {
      assert.equal(readers.test(await authorize.approve()), scope !== "personal");
      assert.equal(readers.test(await watch.approve()), scope !== "personal");
    });
    const view = await f.call(ctx, { action: "read" });
    assert.equal(/Everyone in the Teams group chat or channel .* private Doc/.test(JSON.stringify(view)), scope !== "personal");
    assert.equal(actor.postTo, undefined);
  }
});

test("a goal started on the web or in Slack sends nothing to Teams", async t => {
  const f = await goalsWorkspace(t);
  await db.insert(tables.chat).values({ organizationId: f.orgId, platform: "teams", threadRootId: f.memberId, chatType: "p2p", channelId: "personal" });
  const main = f.makeContext("CPUBLIC"), current = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  main.session.auth = { current, initiator: current } as never;
  const { prompt, started } = await f.start(main as unknown as ToolContext);
  assert.doesNotMatch(prompt, readers);
  assert.equal(started.path, "/goals/" + started.id);
  const page = await f.onPage(started.id);
  await page.update("Which store?");
  await pauseGoalWithNotice(f.orgId, started.id, "credits");
  await changeGoal(page.actor, started.id, { action: "resume" });
  await page.finish();
  assert.equal(f.emails.length, 3);

  const slack = f.makeContext("CPUBLIC") as unknown as ToolContext;
  const thread = await f.start(slack, { title: "Slack goal" });
  assert.equal((await f.stored(thread.started.id)).chat?.platform, "slack");
  assert.equal(await f.postTo(thread.started.id), undefined);
  await f.call(slack, { action: "update", plan: [{ step: "Count the orders", done: true }], progress: "Counting", waitingFor: "Which store?" });
  await f.call(slack, { action: "finish", result: "Total: 12" });
  assert.equal((await f.stored(thread.started.id)).status, "completed");
  assert.deepEqual(f.state.posts, []);
});

test("cards and messages follow the language of the goal", async t => {
  const f = await goalsWorkspace(t);
  const words = {
    en: ["Count the orders in the north store", "Everyone in the channel or group chat", "needs your answer", "is done", "Open goal"],
    zh: ["统计北区门店的订单", "群聊或频道内所有人", "需要你在目标页面回答", "已完成", "查看目标"],
    "pt-BR": ["Contar os pedidos da loja norte e não esquecer as devoluções", "Todos no canal ou no chat em grupo", "precisa da sua resposta", "foi concluída", "Ver meta"],
    de: ["Bestellungen der Filiale zählen und die Liste aktualisieren", "Alle im Kanal oder Gruppenchat", "braucht deine Antwort", "ist erreicht", "Ziel öffnen"],
  };
  for (const locale of LOCALES) {
    const [title, notice, answer, done, open] = words[locale];
    const { prompt, started } = await f.start(f.context("groupChat"), { title, doneWhen: title, plan: [title] });
    assert.ok(prompt.startsWith(goalCardCopy[locale][0]) && prompt.includes(notice), locale);
    const page = await f.onPage(started.id);
    await page.update("?");
    await page.finish("12");
    const [asked, ended] = f.state.posts.splice(0);
    assert.ok(asked.text.includes(`**${title}** ${answer}`) && asked.text.includes(`[${open}](`), asked.text);
    assert.ok(ended.text.includes(`**${title}** ${done}`) && ended.text.includes(`[${open}](`), ended.text);
  }
});
