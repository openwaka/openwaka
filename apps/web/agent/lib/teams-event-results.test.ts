import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { changeEventHandler, createEventTrigger, db, enqueueEvent, eventTriggers, issueWebhookSetup, tables } from "@waka/db";
import { eq, like } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import type { SessionAuthContext } from "eve/context";

import { triggerRequest } from "../../lib/api/event-triggers";
import { disconnectTeams } from "../../lib/api/teams-connection";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import triggers from "../tools/event_triggers";
import rooms from "../tools/teams_rooms";
import { approvalCard } from "./approval-fixture";
import { dispatchEvents } from "./event-dispatch";
import { teamsWait } from "./teams-channel-members";
import { teamsWorkspace } from "./teams-room-fixture";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const evaluate = dynamicEvaluate(triggers);
const { createCrossChannelToFn } = requireEve("#channel/cross-channel-receive.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
after(() => db.$client.end());

type Scope = "personal" | "groupChat" | "channel";
const instruction = { title: "Orders", instruction: "Summarize the new order." };
const webhook = { ...instruction, kind: "webhook" };
const script = { ...webhook, handlerType: "script", scriptSource: "print('Order 7')" };
const printed = async () => ({ ok: true, timedOut: false, exitCode: 0, stderr: "", output: "Order 7" } as const);
const paths = {
  personal: "/emea/v3/conversations/personal/activities",
  groupChat: "/emea/v3/conversations/groupChat/activities/root",
  channel: "/emea/v3/conversations/channel;messageid=root/activities/root",
};

async function world(t: TestContext) {
  // tsx loads the channels as CommonJS. Chat SDK exposes only its import condition.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  t.after(() => hook.deregister());
  const w = await teamsWorkspace(t);
  process.env.TEAMS_SIGN_IN = "";
  const actor = { organizationId: w.orgId, userId: w.userId };
  const { default: teams } = await import("../channels/teams");
  type Started = { command: { auth: SessionAuthContext; payload: { state: object } } };
  const started = t.mock.fn<(turn: Started) => Promise<object>>(async () => ({ status: "accepted", sessionId: randomUUID() }));
  const to: RouteHandlerArgs["to"] = createCrossChannelToFn({ dispatchContinuation: started }, [{ ...teams, name: "teams", definition: teams }]);
  const results = () => w.state.posts.filter(({ text }) => text.includes("Order 7"));
  const webMessages = async () => (await db.select({ value: tables.chatStateLists.value }).from(tables.chatStateLists)
    .where(like(tables.chatStateLists.listKey, `%${w.memberId}%`))).map(row => row.value).join("\n");

  /** Ask in this chat, approve the card and run the call. */
  async function create(scope: Scope, input: Record<string, unknown> = webhook, ctx = w.context(scope)) {
    const card = approvalCard((await evaluate(ctx)).create_event_trigger, input, ctx);
    const text = await card.approve();
    const created = await card.execute() as { handlerId: string; sourceId: string; setupLink?: string | null; recovery?: string };
    const [item] = (await eventTriggers(actor)).items.filter(({ id }) => id === created.handlerId);
    w.state.posts.length = 0;
    return { ...created, text, item: item! };
  }
  async function fire(sourceId: string, runScript = printed) {
    const { runs } = await enqueueEvent(w.orgId, sourceId, 2);
    const again = () => dispatchEvents(to, runs, "{}", { runScript });
    await again();
    return { again, read: async () => (await db.query.eventHandlerRun.findFirst({ where: { id: runs[0]!.id } }))! };
  }
  /** What the Teams channel does with the turn Eve started for the newest event. */
  function turn() {
    const { auth, payload } = started.mock.calls.at(-1)!.arguments[0].command;
    const adapter = Reflect.get(teams, "adapter");
    const session = { id: randomUUID(), auth: { current: auth, initiator: auth }, turn: { id: "turn" } };
    const state = { ...adapter.state, ...payload.state };
    const play = (type: string, data: object) => {
      const context = new ContextContainer();
      context.set(SessionKey, session);
      return contextStorage.run(context, () => adapter[type]({ type, data, scope: { turnId: "turn" } },
        { session, view: emptySessionView(), state, ...adapter.createAdapterContext({ state }) }));
    };
    return {
      auth,
      reply: (value = "Order 7 is paid.") => play("content.completed", { partId: "p", kind: "text", phase: "reply", value }),
      settle: (outcome = "completed") => play("turn.settled", { turnId: "turn", outcome, ...(outcome === "failed" && { error: { code: "server_error" } }) }),
    };
  }
  return { ...w, actor, started, results, webMessages, create, fire, turn };
}

test("an automation made in a private Teams chat reports back to it, exactly once", async t => {
  const w = await world(t);
  const { text, item, sourceId, setupLink } = await w.create("personal");
  assert.match(text, /Results go to your private chat · Microsoft Teams/);
  assert.match(setupLink!, /in this chat/);
  assert.deepEqual([item.deliveryChannel, item.deliveryPlatform], ["chat", "teams"]);
  const chat = await db.query.chat.findFirst({ where: { id: item.targetChatId! } });
  assert.deepEqual([chat?.platform, chat?.chatType, chat?.threadRootId], ["teams", "p2p", w.memberId]);

  const run = await w.fire(sourceId);
  assert.equal(w.started.mock.callCount(), 1, (await run.read()).errorMessage ?? "");
  const turn = w.turn();
  assert.equal(turn.auth.attributes.scheduledRecipientMemberId, w.memberId);
  assert.equal(await dynamicEvaluate(rooms)({ session: { id: "run", auth: { current: turn.auth, initiator: turn.auth } } }), null,
    "what an event brings in never opens other channels and chats");
  await turn.reply();
  await turn.reply();
  await turn.settle();
  await run.again();
  assert.deepEqual(w.results(), [{ path: paths.personal, text: "Order 7 is paid." }]);
  assert.equal((await run.read()).status, "completed");
  assert.equal(w.started.mock.callCount(), 1);

  const quiet = await w.fire(sourceId);
  await w.turn().settle();
  assert.equal((await quiet.read()).status, "completed", "a turn may have nothing to say");
  const broken = await w.fire(sourceId);
  await w.turn().settle("failed");
  assert.equal((await broken.read()).status, "failed");
  assert.equal(w.results().length, 1);
  assert.equal(await w.webMessages(), "", "nothing goes to web chat");

  const printing = await w.create("personal", script);
  const output = await w.fire(printing.sourceId);
  await output.again();
  assert.deepEqual(w.results(), [{ path: paths.personal, text: "Order 7" }]);
  assert.equal((await output.read()).status, "completed");
});

test("a finished script result waits out a short Teams outage", async t => {
  const w = await world(t);
  const { sourceId } = await w.create("personal", script);
  const outage = () => {
    w.state.mode = "down";
    return printed();
  };
  const sleep = t.mock.method(teamsWait, "sleep", async () => { w.state.mode = "ok"; });
  const run = await w.fire(sourceId, outage);
  assert.equal(sleep.mock.callCount(), 1);
  await run.again();
  assert.deepEqual(w.results(), [{ path: paths.personal, text: "Order 7" }]);
  assert.equal((await run.read()).status, "completed");

  sleep.mock.mockImplementation(async () => {});
  const lost = await w.fire(sourceId, outage);
  assert.match((await lost.read()).errorMessage!, /Teams conversation/);
  assert.equal(w.results().length, 1);
});

for (const scope of ["groupChat", "channel"] as const) {
  test(`an automation made in an internal Teams ${scope} answers in the same thread, like a scheduled task`, async t => {
    const w = await world(t);
    for (const [locale, everyone] of [["zh", "这个对话里的所有人"], ["pt-BR", "Todos nesta conversa"], ["de", "Alle in dieser Unterhaltung"], ["en", "Everyone in this conversation"]] as const) {
      await db.update(tables.user).set({ locale }).where(eq(tables.user.id, w.userId));
      const ctx = w.context(scope), card = approvalCard((await evaluate(ctx)).create_event_trigger, webhook, ctx);
      const text = await card.approve();
      assert.ok(text.includes("Microsoft Teams · ") && text.includes(everyone), text);
    }
    const { item, sourceId, handlerId } = await w.create(scope);
    assert.deepEqual([item.deliveryPlatform, item.visibility], ["teams", "org"]);
    const run = await w.fire(sourceId), turn = w.turn();
    assert.equal(turn.auth.principalType, "service", "a shared room never gets a run with the creator's own access");
    await turn.reply();
    await turn.settle();
    assert.deepEqual(w.results(), [{ path: paths[scope], text: "Order 7 is paid." }]);
    assert.equal((await run.read()).status, "completed");

    // A guest joined while the run was working. The saved script output stays out of the room too.
    const late = await w.fire(sourceId);
    const { sourceId: printing } = await w.create(scope, script);
    w.state.mode = "guest";
    await w.turn().reply();
    await w.turn().settle();
    assert.match((await late.read()).errorMessage!, /Teams conversation/);
    assert.match((await (await w.fire(sourceId)).read()).errorMessage!, /Teams conversation/);
    assert.match((await (await w.fire(printing)).read()).errorMessage!, /Teams conversation/);
    assert.deepEqual(w.results(), []);
    assert.doesNotMatch(await w.webMessages(), /Order 7/, "the creator hears about it, but the result is not sent elsewhere");
    assert.equal(await evaluate(w.context(scope)), null, "no automation can be made there either");
    w.state.mode = "ok";
    await changeEventHandler(w.actor, handlerId, "delete");
  });
}

test("an approval from a later group message keeps the thread the card was about", async t => {
  const w = await world(t);
  const asked = w.context("groupChat");
  const card = approvalCard((await evaluate(asked)).create_event_trigger, webhook, asked);
  await card.approve();
  const execute = async (extra: Record<string, unknown>) => {
    const later = w.context("groupChat", extra).session.auth;
    asked.session.auth = later;
    return card.execute();
  };
  await assert.rejects(execute({ teamsConversationId: "another" }), /unavailable|changed|required/i);
  const again = w.context("groupChat"), next = approvalCard((await evaluate(again)).create_event_trigger, webhook, again);
  await next.approve();
  again.session.auth = w.context("groupChat", { teamsReplyToId: "later" }).session.auth;
  const { sourceId } = await next.execute() as { sourceId: string };
  await w.fire(sourceId);
  await w.turn().reply();
  assert.deepEqual(w.results(), [{ path: paths.groupChat, text: "Order 7 is paid." }]);
});

test("nothing is delivered after the creator left the team or Teams was disconnected", async t => {
  await t.test("the creator left", async t => {
    const w = await world(t);
    const { sourceId } = await w.create("personal");
    const running = await w.fire(sourceId);
    await db.delete(tables.member).where(eq(tables.member.id, w.memberId));
    await w.turn().reply();
    await w.turn().settle();
    const run = await running.read();
    assert.equal(run.status, "failed");
    assert.match((await (await w.fire(sourceId)).read()).errorMessage!, /no longer a team member/);
    assert.equal(w.started.mock.callCount(), 1);
    assert.deepEqual(w.state.posts, []);
  });
  await t.test("Teams was disconnected", async t => {
    const w = await world(t);
    const { sourceId } = await w.create("personal"), printing = await w.create("personal", script);
    const running = await w.fire(sourceId);
    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, w.memberId));
    const { id: connectionId } = (await db.query.teamsConnection.findFirst({ where: { organizationId: w.orgId } }))!;
    await disconnectTeams({ ...w.actor, memberId: w.memberId, role: "admin" } as never, connectionId);
    await w.turn().reply();
    await w.turn().settle();
    for (const run of [running, await w.fire(sourceId), await w.fire(printing.sourceId)]) {
      const { status, errorMessage } = await run.read();
      assert.equal(status, "failed");
      assert.match(errorMessage!, /Teams conversation/);
    }
    assert.equal(w.started.mock.callCount(), 1);
    assert.deepEqual(w.state.posts, []);
    assert.match(await w.webMessages(), /couldn’t deliver the result/);
    assert.doesNotMatch(await w.webMessages(), /Order 7/);
  });
});

test("a run whose automation moved or whose answer Teams never confirmed is reported as failed, not sent again", async t => {
  const w = await world(t);
  const { sourceId, handlerId } = await w.create("personal");
  const moved = await w.fire(sourceId);
  await changeEventHandler(w.actor, handlerId, { deliveryChannel: "web" });
  await w.turn().reply();
  await w.turn().settle();
  assert.match((await moved.read()).errorMessage!, /destination changed/);
  assert.deepEqual(w.results(), []);

  const { sourceId: other } = await w.create("personal");
  const lost = await w.fire(other);
  w.state.fails = 502;
  await w.turn().reply();
  w.state.fails = 0;
  await w.turn().reply();
  await w.turn().settle();
  await lost.again();
  assert.match((await lost.read()).errorMessage!, /did not confirm/);
  assert.deepEqual(w.results(), []);
});

test("a Teams-only member uses event automations without a web page", async t => {
  const w = await world(t);
  await w.teamsOnly();
  const ctx = w.context("personal");
  for (const [deliveryChannel, reason] of [["web", /no web sign-in/], ["slack_dm", /no email address to match with Slack/]] as const) {
    const card = approvalCard((await evaluate(ctx)).create_event_trigger, { ...webhook, deliveryChannel }, ctx);
    assert.match(await card.denial(), reason);
    await assert.rejects(card.execute(), reason);
  }
  const { item, sourceId, handlerId, setupLink, recovery } = await w.create("personal");
  assert.equal(item.deliveryPlatform, "teams");
  assert.equal(setupLink, null, "the link opens a page that needs a web sign-in");
  assert.match(recovery!, /admin[^]*New setup link/);
  const move = approvalCard((await evaluate(ctx)).manage_event_trigger, { handlerId, action: "update", deliveryChannel: "web" }, ctx);
  assert.match(await move.denial(), /no web sign-in/);
  await assert.rejects(move.execute(), /no web sign-in/);
  await w.fire(sourceId);
  await w.turn().reply();
  await w.turn().settle();
  assert.deepEqual(w.results(), [{ path: paths.personal, text: "Order 7 is paid." }]);

  // They only have Teams, so a failed delivery is reported in their own Teams chat.
  w.state.posts.length = 0;
  const room = await w.create("channel");
  w.state.mode = "guest";
  await w.fire(room.sourceId);
  assert.deepEqual(w.state.posts.map(({ path }) => path), [paths.personal]);
  assert.match(w.state.posts[0]!.text, /couldn’t deliver the result of “Orders”/);
});

test("a setup link that a Teams-only member cannot open never replaces the one an admin has", async t => {
  const w = await world(t);
  await w.teamsOnly();
  const { sourceId, handlerId } = await w.create("personal");
  assert.ok(await issueWebhookSetup(w.actor, sourceId));
  const hash = async () => (await db.query.eventSource.findFirst({ where: { id: sourceId } }))!.setupTokenHash;
  const saved = await hash();
  const ask = async () => {
    const ctx = w.context("personal");
    return approvalCard((await evaluate(ctx)).manage_event_trigger, { handlerId, action: "setup_link" }, ctx).execute() as Promise<{ setupLink: string | null; recovery?: string; openUrl?: string }>;
  };
  const refused = await ask();
  assert.equal(refused.setupLink, null);
  assert.match(refused.recovery!, /admin[^]*New setup link/);
  assert.match(refused.openUrl!, /\/reminders/);
  assert.equal(await hash(), saved);
  assert.equal(w.state.posts.length, 0);

  process.env.TEAMS_SIGN_IN = "1";
  assert.match((await ask()).setupLink!, /in this chat/);
  assert.notEqual(await hash(), saved);
  assert.match(w.state.posts[0]!.text, /webhook-setup/);
});

test("with Continue with Microsoft Teams on, a Teams-only member can use web chat but not Slack", async t => {
  const w = await world(t);
  await w.teamsOnly();
  process.env.TEAMS_SIGN_IN = "1";
  const { item, handlerId, setupLink } = await w.create("personal", { ...webhook, deliveryChannel: "web" });
  assert.equal(item.deliveryChannel, "web");
  assert.ok(setupLink);
  const ctx = w.context("personal"), tools = await evaluate(ctx);
  for (const card of [approvalCard(tools.create_event_trigger, { ...webhook, deliveryChannel: "slack_dm" }, ctx),
    approvalCard(tools.manage_event_trigger, { handlerId, action: "update", deliveryChannel: "slack_dm" }, ctx)]) {
    assert.match(await card.denial(), /no email address to match with Slack/);
    await assert.rejects(card.execute(), /no email address to match with Slack/);
  }
});

test("an existing automation keeps its destination until someone moves it from Teams", async t => {
  const w = await world(t);
  setSessionResolverForTests(async () => w.userId);
  t.after(() => setSessionResolverForTests());
  const { handlerId } = await createEventTrigger(w.actor, { kind: "webhook", name: "Store", authMode: "hmac_sha256" }, { ...instruction, deliveryChannel: "web" });
  const saved = async () => (await eventTriggers(w.actor)).items.find(({ id }) => id === handlerId)!;
  const ctx = w.context("personal"), { manage_event_trigger } = await evaluate(ctx);
  const update = async (input: object) => {
    const card = approvalCard(manage_event_trigger, { handlerId, action: "update", ...input }, ctx);
    const text = await card.approve();
    await card.execute();
    return text;
  };
  await update({ instruction: "Summarize it briefly." });
  assert.equal((await saved()).deliveryChannel, "web");
  assert.match(await update({ deliveryChannel: "chat", deliveryPlatform: "teams" }), /your private chat · Microsoft Teams/);
  const { targetChatId, deliveryPlatform } = await saved();
  assert.equal(deliveryPlatform, "teams");

  // An edit cannot replace an existing target with an unverified Teams address.
  const patch = (body: object) => triggerRequest(new Request("https://example.test/", { method: "PATCH", body: JSON.stringify(body) }),
    { params: Promise.resolve({ orgId: w.orgId, handlerId }) });
  assert.equal((await patch({ instruction: "Summarize the order." })).status, 200);
  assert.equal((await saved()).targetChatId, targetChatId);
  assert.equal((await patch({ deliveryChannel: "chat", deliveryPlatform: "teams" })).status, 400);
  const slack = w.makeContext("DCREATOR");
  assert.match(await approvalCard((await evaluate(slack)).manage_event_trigger,
    { handlerId, action: "update", deliveryChannel: "chat", deliveryPlatform: "teams" }, slack).denial(), /from that Teams chat/);
});

test("the web form can select only a verified existing Teams DM and binds that chat", async t => {
  const w = await world(t);
  setSessionResolverForTests(async () => w.userId);
  t.after(() => setSessionResolverForTests());
  const context = { params: Promise.resolve({ orgId: w.orgId }) };
  const choices = async () => {
    const result = await triggerRequest(new Request("https://example.test/?view=teams"), context);
    assert.equal(result.status, 200);
    return (await result.json() as { options: { personal: boolean; id: string }[] }).options.filter(item => item.personal);
  };
  const create = (target: string) => triggerRequest(new Request("https://example.test/", {
    method: "POST", body: JSON.stringify({ name: "Webhook", title: "Status update", instruction: "Summarize the order.",
      deliveryChannel: "chat", deliveryPlatform: "teams", deliveryTeamsTarget: target }),
  }), context);
  assert.deepEqual(await choices(), []);
  const { item } = await w.create("personal");
  const [dm] = await choices();
  assert.ok(dm);
  assert.equal((await create("a".repeat(64))).status, 400);
  const result = await create(dm.id);
  assert.ok(result.ok);
  const { handlerId } = await result.json() as { handlerId: string };
  const saved = (await eventTriggers(w.actor)).items.find(row => row.id === handlerId);
  assert.equal(saved?.targetChatId, item.targetChatId);
  assert.equal(saved?.deliveryPlatform, "teams");
  w.state.mode = "down";
  assert.equal((await create(dm.id)).status, 400);
});
