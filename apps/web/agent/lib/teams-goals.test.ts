import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { changeGoal, db, openChannelSecret, parseWebThreadId, startGoal, tables, webConversationThreadId, webThreadId, type GoalActor } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { emptySessionView, foldEvents, type InteractionRequest } from "eve/events";
import { SessionStrandedError } from "eve/channels";
import { sessions } from "eve/server";
import { SessionNotActiveError } from "eve/sessions";
import type { DynamicContext, ToolContext } from "eve/tools";

import { budgetOffer } from "../../lib/aisa-choices";
import { changeGoalForMember, listGoalsForMember, getGoalForMember } from "../../lib/api/goals-api";
import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import { alwaysOffer } from "@waka/protocol/connector-always-approve";
import { goalAccountsNotice, goalCardCopy } from "@waka/protocol/goal-plan";
import { LOCALES } from "../../lib/locale";
import { withScript } from "@waka/protocol/script-approval";
import { clickMessage } from "@waka/protocol/web-chat";
import goalsHook from "../hooks/goals";
import dynamicGoal, { goal } from "../tools/goal";
import { approvalCard } from "./approval-fixture";
import { MESSAGE_FIRST } from "./goal-auth";
import { goalView, notifyWebGoal, pauseGoalWithNotice, postGoalPaused, trackGoalApproval } from "./goals";
import { dispatchDueReminders } from "./scheduled-run";
import { microsoftAccountId, teamsMembership } from "./teams-member";
import { teamsMessaging } from "./teams-messaging";
import { captureSlackDms } from "./slack-room-fixture";
import { scopes, serviceUrl, teamsWorkspace } from "./teams-room-fixture";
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
const { SessionKey } = requireEve("#context/keys.js");
const eveView = requireEve("#protocol/session-projection/fold.js");
const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");
const { createCrossChannelToFn } = requireEve("#channel/cross-channel-receive.js");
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

type Run = { text: string };
type Block = { inlines?: Run[]; id?: string; choices?: { title: string }[]; items?: Block[] };
type Card = { body: Block[]; actions: { type: string; title: string; url?: string; data?: Record<string, string>; associatedInputs?: string }[] };
/** A card as people read it, and what one of its buttons sends. */
function read(content: unknown) {
  const { body, actions } = content as Card;
  return {
    text: body.flatMap(item => item.inlines ? [item.inlines.map(run => run.text).join("")] : item.choices?.map(choice => choice.title) ?? []).join("\n"),
    buttons: actions.map(action => action.title), actions, body,
    press: (title: string, inputs = {}): Record<string, string> => ({ ...actions.find(action => action.title === title)!.data, ...inputs }),
  };
}
type Sent = { address: string; message?: string; answers?: { interactionId: string; optionId?: string; text?: string }[]; context?: string[]; answerText?: string; turnPolicy?: unknown; idempotencyKey?: string; auth: { attributes: Record<string, string> } };
const options = [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }];

async function goalsWorkspace(t: TestContext) {
  const f = await teamsWorkspace(t);
  const { orgId, userId, memberId } = f;
  await db.update(tables.user).set({ name: "Ada" }).where(eq(tables.user.id, userId));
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
  const readGoals = async (ctx: ToolContext, input = {}) => await call(ctx, { action: "read", ...input }) as
    { goals: { title: string; path: string; status: string; progress?: string; waitingFor?: string }[]; accounts?: { label?: string }[] };
  const stored = async (id: string) => (await db.query.reminder.findFirst({ where: { id }, with: { chat: true } }))!;
  const postTo = async (id: string) => ((await stored(id)).board as { postTo?: string }).postTo;
  setSessionResolverForTests(async () => userId);
  setActiveOrgResolverForTests(async () => orgId);
  t.after(() => { setSessionResolverForTests(); setActiveOrgResolverForTests(); });
  const web = await import("../channels/web"), adapter = Reflect.get(web.channel, "adapter");
  /** What reaches the web conversations in Eve, and the answers to requests of a fixed session. */
  const inbox: Sent[] = [], responses: (Omit<Sent, "address"> & { sessionId: string })[] = [],
    /** Eve takes nothing while it is `down`. `meanwhile` runs before it takes something, and `after` before the sender hears of it. */
    eve: { down: boolean; gone?: Error; meanwhile?: () => Promise<unknown>; after?: () => Promise<unknown> } = { down: false };
  const live = new Map<string, object[]>();
  const accept = async <T extends { idempotencyKey?: string }>(list: T[], input: T) => {
    await eve.meanwhile?.();
    if (eve.down) throw new SessionNotActiveError({ retryable: true });
    // Eve drops an answer it already has. The delivery it returns for that one never ends.
    if (!input.idempotencyKey || !list.some(({ idempotencyKey }) => idempotencyKey === input.idempotencyKey)) list.push(input);
    await eve.after?.();
    return { sessionId: "web-session", deliveryId: randomUUID(), async *stream() {} };
  };
  t.mock.method(sessions, "attach", (id: string) => ({ id, async *stream() { yield* live.get(id) ?? []; } }) as never);
  t.mock.method(sessions, "respond", async (sessionId: string, answers: never, input: never) => {
    if (eve.gone) throw eve.gone;
    return accept(responses, { ...input as Sent, sessionId, answers }) as never;
  });
  const from = (address: string) => ({
    send: async (message: string, input: Sent) => accept(inbox, { ...input, address, message }),
    respond: async (answers: never, input: Sent) => accept(inbox, { ...input, address, answers }),
  });
  // Eve's own path from one channel to another, up to the inbox of the session.
  const to = createCrossChannelToFn({ async dispatchContinuation({ continuationToken, command }: { continuationToken: string; command: Sent & { principalPolicy?: string; payload: Pick<Sent, "message" | "context"> & { __eveInputText?: string } } }) {
    const { payload: { message, context, __eveInputText: answerText }, auth, turnPolicy: mode, principalPolicy: principal, idempotencyKey } = command;
    const turnPolicy = principal ? { mode, principal } : mode;
    return { status: "accepted", ...await accept(inbox, { address: continuationToken.replace(/^web:/, ""), message, context, answerText, auth, turnPolicy, idempotencyKey }) };
  } }, [{ ...web.channel, name: "web", definition: web.channel }]);
  const bot = teamsMessaging({ credentials: { webhookVerifier: () => true, tokenProvider: () => "fixture" } }).routes[0]!;
  /** Someone uses a card in the owner's private Teams chat. */
  async function click(data: object, { id = randomUUID() as string, sender = f.sender as object } = {}) {
    const work: Promise<unknown>[] = [];
    await (bot.handler as (...args: unknown[]) => Promise<Response>)(new Request("https://example.test/eve/v1/teams", { method: "POST", body: JSON.stringify({
      id, channelId: "msteams", type: "message", text: "", value: data, replyToId: "card", serviceUrl, from: sender, recipient: { id: "bot" },
      conversation: { id: "personal", conversationType: "personal", tenantId: f.tenant }, channelData: { tenant: { id: f.tenant } },
    }) }), { from, to, resolveSession: async () => undefined, waitUntil: (task: Promise<unknown>) => work.push(task) });
    await Promise.all(work);
  }
  const route = (method: string) => web.channel.routes.find(item => item.method === method)!.handler as (request: Request, args: object) => Promise<Response>;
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
    /** The page is open while it posts or shows the conversation. Afterwards the owner is gone again. */
    const leave = () => db.delete(tables.chatStateCache).where(and(eq(tables.chatStateCache.keyPrefix, "web"), like(tables.chatStateCache.cacheKey, `present:${threadId}`)));
    const conversation = parseWebThreadId(threadId)!.conversation;
    async function post(text: string, metadata = {}) {
      const response = await route("POST")(new Request("http://localhost/eve/v1/web", { method: "POST",
        body: JSON.stringify({ id: conversation, messages: [{ role: "user", id: randomUUID(), metadata, parts: [{ type: "text", text }] }] }) }), { from, waitUntil() {} });
      await response.text();
      await leave();
      return response.status;
    }
    /** What the page shows, without who wrote it. */
    async function shows() {
      const { messages } = await (await route("GET")(new Request("http://localhost/eve/v1/web?conversation=" + conversation), {})).json();
      await leave();
      return (messages as { id: string; role: string; parts: { text: string }[] }[]).map(({ id: messageId, role, parts }) => ({ id: messageId, role, text: parts[0]!.text }));
    }
    /** Keeps this as the web channel would. */
    const keep = async (key: string, value: unknown) => {
      await db.insert(tables.chatStateCache).values({ keyPrefix: "web", cacheKey: key, value: JSON.stringify(value), expiresAt: new Date(Date.now() + 60_000) });
    };
    /** Waka reads the owner's last message. */
    async function reads() {
      const sent = await db.query.chatStateCache.findFirst({ where: { keyPrefix: "web", cacheKey: `sent:${memberId}:${threadId}` } });
      await keep(`settled:${JSON.parse(sent!.value)}`, "completed");
    }
    const said = async () => (await shows()).filter(message => message.role === "user").map(message => message.text);
    let wake: object | undefined;
    /** A check asks for this and waits, as Eve reports it to the goal and to the web channel. */
    async function asks(request: Pick<InteractionRequest, "kind" | "prompt" | "options">) {
      if (!wake) await dispatchDueReminders(async job => { wake = job.auth; }, (await stored(id)).nextRunAt!, { reminderIds: [id] });
      const sessionId = randomUUID(), interactionId = randomUUID(), turnId = randomUUID(), callId = randomUUID();
      const view = eveView.emptySessionView(), channelState = { ...adapter.state }, facts: object[] = [];
      const session = { id: sessionId, sessionId, auth: { current: wake as Sent["auth"] }, turn: { id: turnId } };
      const context = new ContextContainer();
      context.set(SessionKey, session);
      live.set(sessionId, facts);
      const fold = (type: string, data: object) => {
        const fact = { type, scope: { turnId }, data };
        eveView.foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
        facts.push(fact);
        return fact;
      };
      const emit = async (type: string, data: object) => {
        const fact = fold(type, data);
        await Reflect.get(goalsHook.events, type)?.(fact, { session, view: snapshotOf(view) });
        await contextStorage.run(context, () => adapter[type](fact, { view, state: channelState, session, channel: { state: channelState }, waitUntil() {} }));
      };
      fold("turn.started", { turnId, cause: { deliveryId: turnId } });
      fold("call.requested", { callId, owner: { runId: "model" }, capability: { kind: "tool", name: "connector_execute_action" } });
      const pause = () => emit("turn.paused", { turnId, awaiting: [{ interactionId }] });
      await emit("interaction.opened", { interactionId, subject: { callId }, request });
      await pause();
      return { sessionId, interactionId, pause,
        /** Eve did not take the last answer. */
        /** The session ends without a word about its request, as one from before an upgrade. */
        ends: () => { facts.push({ type: "session.ended", data: { outcome: "failed" } }); },
        refuses: () => emit("response.settled", { interactionId, outcome: "refused" }),
        /** What the web channel makes of the last answer. */
        delivers: () => adapter.deliver(responses.at(-1), { state: channelState, session }),
        /** Eve took the last answer from Teams, or the given one. */
        async settle(outcome = "accepted", response: object | undefined = responses.at(-1)?.answers?.[0]) {
          session.auth.current = responses.at(-1)?.auth ?? session.auth.current;
          await emit("interaction.settled", { interactionId, outcome, response });
        } };
    }
    return { id, ctx: ctx as unknown as ToolContext, actor, threadId, update, finish, look, waits, post, said, shows, asks, keep, reads };
  }
  const board = async (id: string) => (await stored(id)).board;
  /** The only new card in the owner's private chat. */
  function card() {
    const [sent, ...others] = f.state.cards.splice(0);
    assert.deepEqual([decodeURIComponent(sent!.path), others.length], [places.personal, 0]);
    return read(sent!.content);
  }
  const posted = () => f.state.posts.splice(0);
  /** Waka answers clicks that did nothing once in a while. */
  async function forgetRefusals() {
    posted();
    await db.delete(tables.chatStateCache).where(and(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-refusal"), inArray(tables.chatStateCache.cacheKey,
      ["paused", "ended"].map(reason => createHash("sha256").update(JSON.stringify([f.tenant, "personal", reason, "card"])).digest("hex")))));
  }
  const updated = () => f.state.updates.splice(0).map(({ path, content }) => {
    assert.equal(path, places.personal + "/card");
    return read(content);
  });
  t.after(async () => {
    await db.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix='web' AND position(${memberId} in list_key)>0`);
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix='web' AND position(${memberId} in cache_key)>0`);
  });
  const begin = async (scope: Scope = "personal", input = {}) => onPage((await start(f.context(scope), input)).started.id);
  return { ...f, emails, offered, to, start, call, readGoals, stored, postTo, onPage, begin, board, click, card, posted, forgetRefusals, updated, inbox, responses, eve, web };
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
  const ctx = Object.assign(f.context(scope), { to: f.to });
  assert.ok(await f.offered(ctx));
  const { prompt, started } = await f.start(ctx, { connectionIds: [connectionId] });
  assert.ok(prompt.includes(goalAccountsNotice.en[scope === "personal" ? 0 : 1]));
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
  assert.equal(f.inbox.length, 1, "approval dispatches the first check immediately");
  assert.equal(f.inbox[0]!.auth.attributes.goalId, row.id);
  assert.equal(f.inbox[0]!.auth.attributes.webThreadId, row.chat.channelId);
  const duplicate = t.mock.fn(async () => {});
  await dispatchDueReminders(duplicate, new Date(), { reminderIds: [row.id] });
  assert.equal(duplicate.mock.callCount(), 0);
  assert.equal((await db.query.reminderOccurrence.findMany({ where: { reminderId: row.id } })).length, 1);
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

  const inRoom = await f.readGoals(f.context("channel"), { service: "gmail" });
  assert.deepEqual(inRoom.goals, [{ title: "Channel goal", status: "active", path: channel.started.path, progress: "Counting", waitingFor: "Which store?" }]);
  assert.deepEqual(inRoom.accounts!.map(account => account.label).sort(), ["Team mailbox", undefined], "no personal label, as in a Slack channel");
  assert.deepEqual((await f.readGoals(f.context("channel", { teamsConversationId: "channel;messageid=other", teamsReplyToId: "other" }))).goals.map(item => item.title),
    ["Channel goal"], "every thread of a channel has the same readers");
  assert.deepEqual((await f.readGoals(f.context("groupChat"))).goals.map(item => item.title), ["Group goal"]);
  const alone = await f.readGoals(f.context("personal"), { service: "gmail" });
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
  const said = f.posted;
  // The room learns whom the goal waits for, and never what it asks.
  const line = scope === "personal" ? [] : [{ path: places[scope], text: "The goal **Orders** is waiting for Ada." }];

  await page.update("Which store?");
  const asked = f.card();
  assert.equal(asked.text, "The goal Orders needs your answer.\nWhich store?");
  assert.deepEqual(asked.actions.map(action => [action.title, action.url]), [["Send answer", undefined], ["View goal", link(f, id)]]);
  await page.update("Which store, north or south?");
  assert.deepEqual(said(), line);
  await page.update();
  await page.asks({ kind: "approval", prompt: "Send the email to Anna?\nSubject: Orders", options });
  const approval = f.card();
  assert.equal(approval.text, "The goal Orders needs your approval.\nSend the email to Anna?\nSubject: Orders");
  assert.deepEqual(approval.buttons, ["Approve", "Deny", "View goal"]);
  assert.deepEqual(said(), line);
  await db.update(tables.reminder).set({ capMicros: BigInt(1000) }).where(eq(tables.reminder.id, id));
  for (const [reason, words] of [["cap", "reached its credit cap and is paused. You can raise the cap on its page."],
    ["credits", "is paused because your team is out of credits. Once it has credits, resume it on its page."]] as const) {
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
  assert.deepEqual([said(), f.state.cards], [[], []], "the owner just looked at the page");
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
  const posts = captureSlackDms(t);
  await f.call(slack, { action: "finish", result: "Total: 12" });
  assert.deepEqual(posts, [["post", "CPUBLIC", "Total: 12"]]);
  assert.equal((await f.stored(thread.started.id)).status, "completed");
  assert.deepEqual(f.state.posts, []);
});

test("cards and messages follow the language of the goal", async t => {
  const f = await goalsWorkspace(t);
  const words = {
    en: ["Count the orders in the north store", "Everyone in the channel or group chat", "needs your answer", "is waiting for Ada", "is done", "Open goal", "View goal"],
    zh: ["统计北区门店的订单", "群聊或频道内所有人", "需要你回答", "正在等待 Ada", "已完成", "查看目标", "查看目标"],
    "pt-BR": ["Contar os pedidos da loja norte e não esquecer as devoluções", "Todos no canal ou no chat em grupo", "precisa da sua resposta", "está aguardando Ada", "foi concluída", "Ver meta", "Ver meta"],
    de: ["Bestellungen der Filiale zählen und die Liste aktualisieren", "Alle im Kanal oder Gruppenchat", "braucht deine Antwort", "wartet auf Ada", "ist erreicht", "Ziel öffnen", "Ziel ansehen"],
  };
  for (const locale of LOCALES) {
    const [title, notice, answer, waits, done, open, view] = words[locale];
    const { prompt, started } = await f.start(f.context("groupChat"), { title, doneWhen: title, plan: [title] });
    assert.ok(prompt.startsWith(goalCardCopy[locale][0]) && prompt.includes(notice), locale);
    const page = await f.onPage(started.id);
    await page.update("?");
    const { text, buttons } = f.card();
    assert.ok(text.includes(`${title} ${answer}`) && buttons.includes(view), text);
    await page.finish("12");
    const [asked, ended] = f.posted();
    assert.ok(asked.text.includes(`**${title}** ${waits}`), asked.text);
    assert.ok(ended.text.includes(`**${title}** ${done}`) && ended.text.includes(`[${open}](`), ended.text);
  }
});

const batch = "Send 2 emails?\n- To Anna\\_1<br>Hello\n- To Ben";
test("approve, deny, a batch, a budget and always approve reach the check that asked, as the page would send them", async t => {
  const f = await goalsWorkspace(t);
  process.env.WAKA_FLAG_ALWAYS_APPROVE = f.orgId;
  const page = await f.begin("channel");
  const cases = [
    { prompt: "Send the email?", press: "Approve", shows: "Approve", terms: {} },
    { prompt: "Send the email?", press: "Deny", shows: "Deny", terms: {} },
    { prompt: batch, press: "Send selected", inputs: { selection: "2" }, shows: "Send items 2", terms: { batchSelection: "2" } },
    { prompt: batch, press: "Deny all", inputs: { selection: "1,2" }, shows: "Deny all", terms: {} },
    { prompt: "Create a video?\n" + budgetOffer("en", 3_000_000), press: "Approve up to 1,200 credits", shows: "Approve up to 1,200 credits", terms: { budgetMicros: "3000000" } },
    // A card from before the page showed credits.
    { prompt: "Create a video?\n" + budgetOffer("en", 3_000_000, null), press: "Approve up to 1,200 credits", shows: "Approve up to US$3", terms: { budgetMicros: "3000000" } },
    { prompt: "Send the email?\n" + alwaysOffer.en, press: /[Aa]lways/, shows: /[Aa]lways/, terms: {} },
  ];
  for (const { prompt, press, inputs, shows, terms } of cases) {
    const { sessionId, interactionId, delivers, settle } = await page.asks({ kind: "approval", prompt, options });
    const card = f.card(), title = card.buttons.find(button => typeof press === "string" ? button === press : press.test(button))!;
    assert.ok(title, card.buttons.join());
    await f.click(card.press(title, inputs));
    const answer = f.responses.at(-1)!, optionId = /^Deny/.test(title) ? "deny" : "approve";
    assert.equal(answer.sessionId, sessionId);
    assert.deepEqual(answer.answers, [{ interactionId, optionId }]);
    assert.partialDeepStrictEqual(answer.auth, { authenticator: "waka-web", principalId: f.userId, attributes: { memberId: f.memberId, webThreadId: page.threadId, ...terms } });
    // The page finds the running turn by the ID of this message, and reads from its words what was chosen.
    const last = (await page.shows()).at(-1)!;
    assert.deepEqual([last.id, last.role], [answer.auth.attributes.webMessageId, "user"]);
    const label = last.text.slice(clickMessage(interactionId, "").length);
    assert.ok(last.text.startsWith(clickMessage(interactionId, "")) && (typeof shows === "string" ? label === shows : shows.test(label)), last.text);
    // The web channel accepts the terms only for this very card.
    assert.deepEqual((await delivers()).answers, [{ interactionId, optionId }], title);
    await settle(optionId === "deny" ? "declined" : "accepted");
    const [outcome] = f.updated();
    assert.deepEqual(outcome!.buttons, ["View goal"]);
    assert.match(outcome!.text, optionId === "deny" ? /Cancelled by Ada/ : /[Aa]pprove/);
  }
  assert.equal(f.responses.length, cases.length);
  assert.deepEqual(f.inbox, []);
});

test("a card shows text without the backslashes that the page needs, and reads its terms from the original", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin();
  await page.asks({ kind: "approval", prompt: "Send the email?\nSubject: Q4 \\*draft\\* \\[v2\\]\nPath: C:\\\\orders\\_new", options });
  assert.equal(f.card().text, "The goal Orders needs your approval.\nSend the email?\nSubject: Q4 *draft* [v2]\nPath: C:\\orders_new");
  await page.asks({ kind: "approval", prompt: batch, options });
  const card = f.card();
  assert.match(card.text, /To Anna_1\nHello\nTo Ben/);
  await f.click(card.press("Send selected", { selection: "1,2" }));
  assert.equal(f.responses[0]!.auth.attributes.batchSelection, "1,2");
  // A question is plain text on the page too.
  await page.asks({ kind: "question", prompt: "Is the path C:\\_new?", options: [] });
  assert.match(f.card().text, /C:\\_new\?/);
});

test("a script keeps its indentation and blank lines on the card, and one that is too long is approved on the page only", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin(), text = "Create this handler?\nOrders\\_new";
  const inside = "if paid:\n    refund()\n\n    notify()", outside = "if paid:\n    refund()\n\nnotify()";
  const asks = async (source: string) => {
    const { settle } = await page.asks({ kind: "approval", prompt: withScript(text, source), options });
    return { card: f.card(), settled: async () => { await settle("declined", {}); return f.updated()[0]!; } };
  };
  const shown = (source: string) => "Create this handler?\nOrders_new\n" + source.replace(/^ +/gm, spaces => "\u00a0".repeat(spaces.length)).replace("\n\n", "\n\u00a0\n");
  for (const source of [inside, outside]) {
    const { card, settled } = await asks(source);
    assert.equal(card.text, "The goal Orders needs your approval.\n" + shown(source));
    assert.deepEqual(card.buttons, ["Approve", "Deny", "View goal"]);
    assert.ok((await settled()).text.startsWith(shown(source) + "\n"));
  }
  // Folded, the full text has every line.
  const long = Array.from({ length: 60 }, (_, i) => `${" ".repeat(i % 3 * 4)}step_${i}()`), folded = await asks(long.join("\n"));
  const full = folded.card.body.find(item => item.id === "script-full")!.items!;
  assert.deepEqual(full.map(item => item.inlines![0]!.text), long.map(line => line.replaceAll(" ", "\u00a0")));
  assert.ok(folded.card.buttons.includes("Approve"));
  await folded.settled();

  const { card, settled } = await asks("x = 1\n".repeat(700));
  assert.deepEqual(card.buttons, ["View goal"]);
  assert.equal(card.text, "The goal Orders needs your approval.\nCreate this handler?\nOrders_new\nThis script is too long to review here. Open the goal to read and approve it.");
  assert.match((await settled()).text, /^Create this handler\?\nOrders_new\n.*Ada/);
});

test("a click with terms the card did not offer, from someone else or after Eve failed changes nothing", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("groupChat");
  await page.asks({ kind: "approval", prompt: batch, options });
  const rows = f.card();
  for (const inputs of [{ selection: "" }, { selection: "3" }, { selection: "1", budget: "1" }, { selection: "1", always: "true" }, { selection: "1", choice: "other" }]) {
    await f.click(rows.press("Send selected", inputs));
  }
  // Words answer a question only. An approval always takes a button.
  await f.click({ wakaCard: rows.press("Deny all").wakaCard, answer: "yes" });
  await f.click(rows.press("Deny all"), { sender: f.peer });
  f.state.mode = "denied";
  await f.click(rows.press("Deny all"));
  f.state.mode = "ok";
  f.eve.down = true;
  await f.click(rows.press("Deny all")).catch(() => undefined);
  f.eve.down = false;
  assert.deepEqual([f.responses, await page.said()], [[], []], "the page hides a click that did not count");
  await f.click(rows.press("Deny all"));
  assert.equal(f.responses.length, 1, "the card can be used again");
});

test("an answer on the page and one in Teams at the same time count once, and both places show it", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel");
  for (let round = 0; round < 3; round++) {
    const { interactionId, settle } = await page.asks({ kind: "approval", prompt: "Send the email?", options });
    const card = f.card(), before = f.responses.length + f.inbox.length;
    const [status] = await Promise.all([
      page.post(clickMessage(interactionId, "Deny"), { answer: { interactionId, optionId: "deny" } }), f.click(card.press("Approve")),
    ]);
    assert.equal(f.responses.length + f.inbox.length, before + 1);
    const won = (await page.said()).filter(text => text.startsWith(clickMessage(interactionId, "")));
    assert.ok(won.includes(clickMessage(interactionId, status === 200 ? "Deny" : "Approve")), won.join());
    await settle(status === 200 ? "declined" : "accepted", { interactionId });
    assert.match(f.updated()[0]!.text, status === 200 ? /Cancelled by Ada/ : /Approved by Ada/);
  }
  // Between the answer on the page and the update of the card.
  const { interactionId } = await page.asks({ kind: "approval", prompt: "Send the email?", options });
  const card = f.card(), answered = f.responses.length;
  await page.post(clickMessage(interactionId, "Deny"), { answer: { interactionId, optionId: "deny" } });
  await f.forgetRefusals();
  await f.click(card.press("Approve"));
  assert.deepEqual([f.posted().map(post => post.text), f.responses.length], [["This goal no longer waits for this."], answered]);
});

test("a question takes one of its options or the person's own words, once", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel");
  const stores = [{ id: "North", label: "North" }, { id: "South", label: "South" }];
  const first = await page.asks({ kind: "question", prompt: "Which store?", options: stores });
  const choices = f.card();
  assert.deepEqual(choices.buttons, ["North", "South", "Send answer", "View goal"]);
  assert.deepEqual(choices.actions.map(action => action.associatedInputs), ["none", "none", undefined, undefined], "an option needs no words");
  await f.click(choices.press("South", { answer: "" }));
  assert.deepEqual(f.responses.at(-1)!.answers, [{ interactionId: first.interactionId, optionId: "South" }]);
  assert.deepEqual(await page.said(), [clickMessage(first.interactionId, "South")]);
  await first.settle();
  assert.match(f.updated()[0]!.text, /Which store\?\nAnswer: South$/);

  const second = await page.asks({ kind: "question", prompt: "How many orders?", options: [] });
  const open = f.card();
  await f.click(open.press("Send answer", { answer: "   " }));
  assert.equal(f.responses.length, 1, "an empty answer");
  await f.click(open.press("Send answer", { answer: " 12, without returns " }), { id: "same" });
  await f.click(open.press("Send answer", { answer: " 12, without returns " }), { id: "same" });
  assert.deepEqual(f.responses.slice(1).map(response => response.answers), [[{ interactionId: second.interactionId, text: "12, without returns" }]]);
  assert.equal((await page.said()).at(-1), "12, without returns");
  await second.settle();
  assert.match(f.updated()[0]!.text, /How many orders\?\nAnswer: 12, without returns$/);

  // On the page of a shared goal a colleague can answer. Waka reads whose words they are, and the card names the person.
  const third = await page.asks({ kind: "question", prompt: "Which region?", options: [] });
  await third.settle("accepted", { text: '["Bo \\"B\\"", an added colleague, not the owner] North\nand East' });
  assert.match(f.updated()[0]!.text, /Which region\?\nAnswer: Bo "B": North\nand East$/);
});

test("words for a question on the board become the owner's message with the question they answer", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel");
  await page.update("Which store?");
  const card = f.card();
  f.eve.down = true;
  await f.click(card.press("Send answer", { answer: "yes" })).catch(() => undefined);
  f.eve.down = false;
  assert.equal(f.inbox.length, 0);
  await Promise.all([f.click(card.press("Send answer", { answer: "yes" })), f.click(card.press("Send answer", { answer: "yes" }))]);
  assert.equal(f.inbox.length, 1, "two answers at once");
  const sent = f.inbox[0]!;
  assert.partialDeepStrictEqual(sent, { address: page.threadId, message: "yes", answerText: "", turnPolicy: { mode: "steer", principal: "retain" } });
  assert.match(sent.context!.join("\n"), /as the answer to this question of the goal: "Which store\?"/);
  assert.equal(sent.auth.attributes.webMessageId, (await page.shows()).at(-1)!.id);
  assert.match(f.updated()[0]!.text, /Which store\?\nAnswer: yes$/);
  // Typed on the page, "yes" would approve a card that is open. The words of this answer never do.
  const { deliver } = Reflect.get(f.web.channel, "adapter"), pending = { interactionId: "other", locale: "en", prompt: "Send it?", options };
  const state = { wakaPendingApprovals: { other: pending }, wakaPromptOrder: ["other"] };
  assert.equal((await deliver(sent, { state, session: { id: "web-session" } }))?.answers, undefined);

  f.posted();
  await f.click(card.press("Send answer", { answer: "Again" }));
  assert.equal(f.inbox.length, 1);
  // The turn that read the answer asks on. The wait is still the same one.
  const { waitingSince } = (await f.board(page.id)) as { waitingSince?: string };
  await page.reads();
  await page.update("And which year?");
  assert.equal(((await f.board(page.id)) as { waitingSince?: string }).waitingSince, waitingSince);
  assert.match(f.card().text, /And which year\?/);
  await page.post("2025");
  assert.match(f.updated()[0]!.text, /And which year\?\nAnswer sent\.$/, "answered on the page");
});

test("the record of a card holds no text of the goal, and an answer to a question that was reworded says so", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel");
  await page.update("Which store?");
  const card = f.card();
  const keyPrefix = "openwaka:teams-card:" + createHash("sha256").update(JSON.stringify([f.tenant, "sender"])).digest("hex");
  const [record, ...others] = (await db.query.chatStateCache.findMany({ where: { keyPrefix } })).map(row => openChannelSecret(row.value));
  assert.ok(record!.includes(page.id));
  assert.equal(others.length, 0);
  assert.doesNotMatch(record!, /store/i);
  // Rewording sends no second card and changes no answer that is on its way.
  await page.update("Which store, north or south?");
  assert.equal(f.state.cards.length, 0);
  await f.click(card.press("Send answer", { answer: "North" }));
  assert.match(f.inbox[0]!.context!.join("\n"), /as the answer to an earlier question of the goal, which now asks: "Which store, north or south\?"/);
  assert.equal(f.updated()[0]!.text, "Answer: North");
});

test("in a shared goal the answer comes with who reads it", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel", { visibility: "org" });
  await page.update("Which store?");
  await f.click(f.card().press("Send answer", { answer: "North" }));
  assert.match(f.inbox[0]!.context!.join("\n"), /Shared goal\. Speaker "Ada" is the owner/);
  assert.equal(f.inbox[0]!.auth.attributes.webAudience, "team");
  assert.equal(f.inbox[0]!.turnPolicy, "steer", "it waits behind a colleague's turn");
});

test("the page shows an answer once Eve has it, once, and never lacks one that Eve has", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel");
  await page.update("Which store?");
  const board = f.card().press("Send answer", { answer: "North" });
  await page.asks({ kind: "question", prompt: "Which year?", options: [] });
  const request = f.card(), query = db.$client.query;
  for (const [data, shown] of [[board, "North"], [request.press("Send answer", { answer: "2024" }), "2024"]] as const) {
    const before = await page.said(), sent = () => f.inbox.length + f.responses.length, count = sent();
    f.eve.down = true;
    await f.click(data).catch(() => undefined);
    f.eve.down = false;
    assert.deepEqual(await page.said(), before, "Eve did not take it");
    let failed = 0;
    const broken = t.mock.method(db.$client, "query", function (this: unknown, ...args: unknown[]) {
      if (!String(args[0]).startsWith("INSERT INTO chat_state_lists")) return Reflect.apply(query, this, args);
      failed++;
      return Promise.reject(new Error("The history could not be saved"));
    } as never);
    await f.click(data).catch(() => undefined);
    broken.mock.restore();
    assert.equal(failed, 1);
    assert.deepEqual([await page.said(), sent()], [before, count], "Eve gets nothing that the page cannot show");
    await f.click(data);
    assert.deepEqual([await page.said(), sent()], [[...before, shown], count + 1]);
  }
});

test("an answer that Eve may have taken stays on the page, and the next try is the same answer", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel"), sent = () => f.inbox.length + f.responses.length;
  /** Eve takes the answer, but the click fails. */
  async function lose(data: object, first?: () => Promise<unknown>) {
    f.eve.after = async () => { await first?.(); throw new Error("The connection was lost"); };
    await f.click(data).catch(() => undefined);
    f.eve.after = undefined;
  }
  await page.update("Which store?");
  const store = f.card().press("Send answer", { answer: "North" });
  await lose(store);
  assert.deepEqual([await page.said(), sent()], [["North"], 1]);
  await f.click(store);
  assert.deepEqual([await page.said(), sent()], [["North"], 1]);
  assert.match(f.updated()[0]!.text, /Which store\?\nAnswer: North$/);
  await page.update("Which year?");
  const year = f.card();
  // Other words are another answer.
  await lose(year.press("Send answer", { answer: "2024" }));
  await f.click(year.press("Send answer", { answer: "2025" }));
  assert.deepEqual([await page.said(), sent()], [["North", "2024", "2025"], 3]);
  f.updated();

  const first = await page.asks({ kind: "approval", prompt: "Send the email?", options }), approve = f.card().press("Approve");
  const click = clickMessage(first.interactionId, "Approve");
  await lose(approve);
  assert.ok(await f.web.waitsFor(page.threadId, first.interactionId), "the page can answer too");
  await f.click(approve);
  assert.deepEqual([(await page.said()).slice(3), sent()], [[click], 4]);
  await first.settle();
  assert.match(f.updated()[0]!.text, /Approved by Ada/);
  // Eve can settle the request before the click fails.
  const second = await page.asks({ kind: "approval", prompt: "Send the email?", options });
  await lose(f.card().press("Approve"), () => second.settle());
  assert.deepEqual((await page.said()).slice(3), [click, clickMessage(second.interactionId, "Approve")]);
});

test("an answer that Eve has counts even when noting it fails", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin(), query = db.$client.query, key = `sent:${f.memberId}:${page.threadId}`;
  await page.update("Which store?");
  const store = f.card().press("Send answer", { answer: "North" });
  let failed = 0;
  const broken = t.mock.method(db.$client, "query", function (this: unknown, ...args: unknown[]) {
    if (!String(args[0]).startsWith("INSERT INTO chat_state_cache") || !(args[1] as unknown[]).includes(key)) return Reflect.apply(query, this, args);
    failed++;
    return Promise.reject(new Error("The database is away"));
  } as never);
  await f.click(store).catch(() => undefined);
  broken.mock.restore();
  assert.equal(failed, 1);
  assert.match(f.updated()[0]!.text, /Which store\?\nAnswer: North$/);
  await f.click(store);
  assert.deepEqual([await page.said(), f.inbox.length, f.posted()], [["North"], 1, []]);
});

test("an answer that stopped halfway can be given again after two minutes", async t => {
  const f = await goalsWorkspace(t);
  const sent = () => f.inbox.length + f.responses.length;
  /** The process stops at this moment, before or after Eve took the answer. */
  const stop = (moment: "meanwhile" | "after", data: object) => new Promise<void>(stopped => {
    f.eve[moment] = () => { f.eve[moment] = undefined; stopped(); return new Promise(() => {}); };
    void f.click(data);
  });
  const now = Date.now;
  async function later(what: () => Promise<unknown>) {
    const clock = t.mock.method(Date, "now", () => now() + 121_000);
    try { await what(); } finally { clock.mock.restore(); }
  }
  for (const moment of ["meanwhile", "after"] as const) {
    const page = await f.begin();
    async function answers(words: string, shown: string[]) {
      const data = f.card().press("Send answer", { answer: words }), count = sent();
      await stop(moment, data);
      await f.click(data);
      assert.deepEqual([sent(), f.posted()], [count + (moment === "after" ? 1 : 0), []], "it may still be on its way");
      await later(() => f.click(data));
      assert.deepEqual([await page.said(), sent(), f.posted()], [shown, count + 1, []]);
    }
    await page.update("Which store?");
    await answers("North", ["North"]);
    assert.match(f.updated()[0]!.text, /Which store\?\nAnswer: North$/);
    const { settle } = await page.asks({ kind: "question", prompt: "Which year?", options: [] });
    await answers("2025", ["North", "2025"]);
    await settle();
    assert.match(f.updated()[0]!.text, /Which year\?\nAnswer: 2025$/);
  }
  // The owner answers on the page instead.
  const page = await f.begin();
  await page.update("Which store?");
  const store = f.card().press("Send answer", { answer: "North" });
  await stop("meanwhile", store);
  const record = await db.query.chatStateCache.findFirst({ where: { cacheKey: store.wakaCard } });
  assert.ok(record!.expiresAt!.getTime() > now() + 29 * 24 * 60 * 60_000, "as long as any card without an answer");
  await later(() => page.post("South"));
  assert.match(f.updated()[0]!.text, /Which store\?\nAnswer sent\.$/);
});

test("when the session that asked is gone, words start a new one and a button closes the card", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel"), stranded = new SessionStrandedError({ sessionId: "old", eveVersion: "1.0.0" } as never);
  const ended = new SessionNotActiveError({ retryable: false });
  for (const [error, question] of [[stranded, "Which store?"], [ended, "Which year?"]] as const) {
    const { ends } = await page.asks({ kind: "question", prompt: question, options: [] });
    const send = f.card().press("Send answer", { answer: "About " + question }), before = await page.said(), count = f.inbox.length;
    if (error === ended) ends();
    f.eve.gone = error;
    f.eve.down = true;
    await f.click(send).catch(() => undefined);
    f.eve.down = false;
    assert.deepEqual([await page.said(), f.inbox.length], [before, count]);
    f.posted();
    await f.click(send);
    await f.click(send);
    assert.deepEqual([await page.said(), f.inbox.length, f.posted()], [[...before, "About " + question], count + 1, []]);
    const sent = f.inbox.at(-1)!;
    assert.partialDeepStrictEqual(sent, { address: page.threadId, message: "About " + question, answerText: "" });
    assert.ok(sent.context!.join().includes(`as the answer to this question of the goal: ${JSON.stringify(question)}`));
    assert.equal(sent.auth.attributes.webMessageId, (await page.shows()).at(-1)!.id);
    const updated = f.updated();
    assert.deepEqual(updated.map(card => [card.text, card.buttons]), [[question + "\nAnswer: About " + question, ["View goal"]]]);
  }
  f.eve.gone = undefined;
  await page.asks({ kind: "approval", prompt: "Send the email?", options });
  const approve = f.card().press("Approve"), before = await page.said(), count = f.inbox.length;
  f.eve.gone = stranded;
  for (let click = 0; click < 2; click++) {
    await f.forgetRefusals();
    await f.click(approve);
    assert.deepEqual(f.posted().map(post => post.text), ["This goal no longer waits for this."]);
    const [card] = f.updated();
    assert.deepEqual(card!.buttons, ["View goal"]);
    assert.match(card!.text, /^Send the email\?\n/);
  }
  assert.deepEqual([await page.said(), f.inbox.length, f.responses], [before, count, []]);
});

test("a second click on an answered card says nothing, unless the answer came from the page", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin(), said = async (data: object) => {
    await f.forgetRefusals();
    await f.click(data);
    return f.posted().map(post => post.text);
  };
  const gone = ["This goal no longer waits for this."], asks = () => page.asks({ kind: "approval", prompt: "Send the email?", options });
  // An approval: at the same time, before the check goes on, and after the card shows the outcome.
  const first = await asks(), approve = f.card().press("Approve");
  await Promise.all([f.click(approve), f.click(approve)]);
  assert.deepEqual([f.posted(), await said(approve)], [[], []]);
  await first.settle();
  assert.match(f.updated()[0]!.text, /Approved by Ada/);
  assert.deepEqual(await said(approve), []);
  assert.equal(f.responses.length, 1);
  // Eve refuses the answer later, so the card counts again.
  const second = await asks(), deny = f.card().press("Deny");
  await f.click(deny);
  await second.refuses();
  await f.click(deny);
  assert.equal(f.responses.length, 3);
  await second.settle("declined");
  // The page answers.
  const third = await asks(), late = f.card().press("Approve");
  await page.post(clickMessage(third.interactionId, "Deny"), { answer: { interactionId: third.interactionId, optionId: "deny" } });
  assert.deepEqual(await said(late), gone);
  await third.settle("declined", {});
  assert.deepEqual(await said(late), gone);

  await page.update("Which store?");
  const words = f.card().press("Send answer", { answer: "North" });
  await Promise.all([f.click(words), f.click(words)]);
  assert.deepEqual([f.posted(), await said(words)], [[], []]);
  await page.reads();
  await page.update("Which year?");
  const year = f.card().press("Send answer", { answer: "2025" });
  await page.post("2024");
  assert.deepEqual(await said(year), gone);
  assert.deepEqual(f.inbox.map(sent => sent.message).filter(Boolean), ["North", "2024"]);
});

test("a question that was just answered is not asked again until Setall has read the answer", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel"), other = await f.begin("channel");
  const asks = async (question: string) => { await page.update(question); return f.state.cards.length; };
  await page.update("Which store?");
  const card = f.card();
  // The check still runs, so it writes its board while the answer is on its way and before it joins.
  let during: number | undefined;
  f.eve.meanwhile = async () => { during = await asks("Which of the stores?"); };
  await f.click(card.press("Send answer", { answer: "What do you mean?" }));
  f.eve.meanwhile = undefined;
  assert.equal(f.inbox.length, 1);
  assert.deepEqual([during, await asks("Which store?")], [0, 0]);
  await page.reads();
  assert.equal(await asks("Which store?"), 1, "it still needs an answer");
  const again = f.card();
  await f.click(again.press("Send answer", { answer: "North" }));
  assert.equal(f.inbox.at(-1)!.message, "North");
  assert.equal(await asks("Is it the north store?"), 0, "the same question in other words");
  await page.reads();
  assert.equal(await asks("Which year?"), 1, "another question");
  f.card();
  await page.post("2025");
  assert.equal(await asks("Which year?"), 0, "answered on the page");

  // A check that began before the goal had colleagues works in another folder.
  await other.update("Which store?");
  await other.keep(`active:${other.threadId}`, { sessionId: "check", turnId: "turn", receipts: [], memberId: f.memberId, shared: true });
  await f.click(f.card().press("Send answer", { answer: "North" }));
  assert.equal(f.inbox.at(-1)!.turnPolicy, "queue");
});

test("a card waits while its goal is paused, and takes no answer once the goal ended, moved on or changed hands", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel"), other = await f.begin("channel");
  await page.asks({ kind: "approval", prompt: "Send the email?", options });
  const approval = f.card();
  await other.update("Which store?");
  const question = f.card();
  const refused = async (words: string, ...clicks: object[]) => {
    for (const data of clicks) {
      await f.forgetRefusals();
      await f.click(data);
      assert.deepEqual(f.posted().map(post => post.text), [words]);
    }
    assert.deepEqual([f.responses, f.inbox], [[], []]);
  };
  const answers = [approval.press("Approve"), question.press("Send answer", { answer: "North" })] as const;
  for (const { actor, id } of [page, other]) await changeGoal(actor, id, { action: "pause" });
  await refused("This goal is paused. Resume it on its page first.", ...answers);
  for (const { actor, id } of [page, other]) await changeGoal(actor, id, { action: "resume" });
  // The question is gone, for example because Waka found the answer itself.
  await other.update();
  await refused("This goal no longer waits for this.", answers[1]);
  await other.update("Which year?");
  const year = f.card();
  for (const { actor, id } of [page, other]) await changeGoal(actor, id, { action: "stop" });
  await refused("This goal no longer waits for this.", answers[0], year.press("Send answer", { answer: "2025" }));
});

test("after a handover the old owner's card does nothing", async t => {
  const f = await goalsWorkspace(t);
  const colleague = await makeTestUser(), memberId = `m-${f.orgId}-${colleague}`;
  t.after(() => dropTestUsers([colleague]));
  await makeTestMember(f.orgId, colleague);
  const page = await f.begin("channel");
  await page.update("Which store?");
  const card = f.card(), owner = { organizationId: f.orgId, userId: f.userId, role: "member" } as Parameters<typeof changeGoalForMember>[0];
  for (const change of [{ action: "people", memberIds: [memberId] }, { action: "offer", memberId }]) assert.ok((await changeGoalForMember(owner, page.id, change)).ok);
  assert.ok((await changeGoalForMember({ ...owner, userId: colleague }, page.id, { action: "accept" })).ok);
  f.posted();
  await f.click(card.press("Send answer", { answer: "North" }));
  assert.deepEqual([f.posted().map(post => post.text), f.inbox], [["This goal no longer waits for this."], []]);
});

test("a request that a new message withdrew says so on its card", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin();
  const { interactionId, settle } = await page.asks({ kind: "approval", prompt: "Send the email?", options });
  f.card();
  await settle("declined", { interactionId, optionId: "deny", text: MESSAGE_FIRST });
  const [card] = f.updated();
  assert.match(card!.text, /No longer needed$/);
  assert.doesNotMatch(card!.text, /Cancelled/);
});

test("the room gets one line for each wait, only while it is internal, and the card arrives anyway", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin("channel");
  const { pause } = await page.asks({ kind: "approval", prompt: "Send the secret report?", options });
  f.card();
  await pause();
  assert.equal(f.state.cards.length, 0, "Eve reports a pause twice");
  const lines = f.posted();
  assert.deepEqual(lines, [{ path: places.channel, text: "The goal **Orders** is waiting for Ada." }]);
  const cached = await db.query.chatStateCache.findMany({ where: { keyPrefix: "openwaka:teams-history:" + f.orgId, value: "1" } });
  assert.equal(cached.length, 0, "a message in the room does not answer it");
  const other = await f.begin("channel");
  f.state.mode = "guest";
  await other.update("Which store?");
  assert.equal(f.card().text, "The goal Orders needs your answer.\nWhich store?");
  assert.deepEqual(f.posted(), [], "a guest joined");
});

test("a card that Teams refuses becomes a text with the link and no way to approve, once", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin();
  f.state.noCards = true;
  const { pause } = await page.asks({ kind: "approval", prompt: "Send the email to Anna?\nSubject: Orders", options });
  await pause();
  assert.deepEqual(f.posted(), [{ path: places.personal, text: `The goal **Orders** needs your approval on its page.\n\nSend the email to Anna?\n\n[Open goal](${link(f, page.id)})` }]);
  await page.finish();
  assert.equal(f.state.cards.length, 0);
});

test("a card that was certainly not sent goes out with the next update, and one that may have arrived does not", async t => {
  const f = await goalsWorkspace(t);
  const page = await f.begin();
  const asks = async (question: string) => { await page.update(question); return f.state.cards.length; };
  const timeout = AbortSignal.timeout;
  for (const [question, failure] of [["Not confirmed?", { mode: "denied" }], ["No answer?", { mode: "hang" }], ["Refused?", { fails: 403 }]] as const) {
    await page.update();
    const limit = t.mock.method(AbortSignal, "timeout", (ms: number) => timeout.call(AbortSignal, Math.min(ms, 100)));
    Object.assign(f.state, failure);
    assert.equal(await asks(question), 0, question);
    limit.mock.restore();
    Object.assign(f.state, { mode: "ok", fails: 0 });
    assert.equal(await asks(question), 1, question);
    assert.match(f.card().text, new RegExp(question.replace("?", "\\?")));
    assert.equal(await asks(question), 0, "once");
  }
  await page.update();
  f.state.fails = 502;
  await asks("Arrived?");
  f.state.fails = 0;
  assert.equal(await asks("Arrived?"), 0, "nobody knows whether the first one arrived");
});

test("a personal account's email is masked on a card that others in the room can read", async t => {
  const f = await goalsWorkspace(t);
  const labelled = async (label: string, owner: string | null) => {
    const id = await mailbox(f, owner);
    await db.update(tables.connection).set({ accountLabel: label }).where(eq(tables.connection.id, id));
    return id;
  };
  const connectionIds = [await labelled("ada.home@example.com", f.memberId), await labelled("Private mailbox", f.memberId), await labelled("team@example.com", null)];
  const accounts = (prompt: string) => prompt.split("\n").filter(line => line.startsWith("gmail · "));
  const full = ["gmail · ada.home@example.com", "gmail · Private mailbox", "gmail · team@example.com"];
  const masked = ["gmail · a***@example.com", ...full.slice(1)];
  for (const scope of scopes) {
    const { prompt, started } = await f.start(f.context(scope), { connectionIds });
    assert.deepEqual(accounts(prompt), scope === "personal" ? full : masked, scope);
    // Only the owner reads the goal's page and their private Teams chat.
    const authorize = approvalCard(goal, { action: "authorize", connectionId: connectionIds[0] }, (await f.onPage(started.id)).ctx);
    await contextStorage.run(new ContextContainer(), async () => assert.deepEqual(accounts(await authorize.approve()), full.slice(0, 1)));
  }
  // Who reads the card matters, not who will read the goal.
  const inThread = (threadId: string) => {
    const ctx = f.makeContext("CPUBLIC"), current = memberAuth("waka-web", f, { webThreadId: threadId });
    ctx.session.auth = { current, initiator: current } as never;
    return ctx as unknown as ToolContext;
  };
  for (const [ctx, expected] of [[f.context("personal"), full], [inThread(webThreadId(f.memberId)), full], [f.context("groupChat"), masked],
    [inThread(webConversationThreadId(f.memberId, "goal-" + randomUUID())), masked]] as const) {
    assert.deepEqual(accounts(await approvalCard(goal, { action: "start", ...plan, connectionIds, visibility: "org" }, ctx).approve()), expected);
  }
});
