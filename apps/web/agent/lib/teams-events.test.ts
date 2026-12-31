import { webhookTeams } from "./webhook-teams";
import { readTeamsDestination } from "./teams-scheduled";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { changeEventHandler, createEventTrigger, db, eventTriggers, startGoal, tables } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq, inArray } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";

import { disconnectTeams } from "../../lib/api/teams-connection";
import triggers from "../tools/event_triggers";
import { receiveTeamsMessage } from "./event-dispatch";
import { teamsEventMessage } from "./teams-event-access";
import { microsoftAccountId } from "./teams-member";
import { teamsMessaging } from "./teams-messaging";
import { rememberTeamsRoom } from "./teams-rooms";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const evaluate = requireEve("#dynamic/definition.js").dynamicEvaluate(triggers);
after(() => db.$client.end());

const sales = "19:sales@thread.tacv2", deals = "19:deals@thread.tacv2", board = "19:board@thread.tacv2", ops = "19:ops@thread.tacv2", hr = "19:hr@thread.tacv2";
const instruction = { title: "Quotes", instruction: "Summarize requests for a quote." };
type Person = { id: string; aadObjectId: string; name: string; email: string; guest?: boolean };

async function world(t: TestContext) {
  // tsx loads the Web channel as CommonJS. Chat SDK exposes only its import condition.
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
  const organizationId = randomUUID(), tenant = randomUUID(), connectionId = randomUUID();
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: organizationId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    BETTER_AUTH_URL: "https://example.test", CHANNEL_SECRET_KEY: randomUUID() });
  await db.insert(tables.organization).values({ id: organizationId, name: "Harbor", slug: organizationId, replyLanguage: "en" });
  const member = async (name: string, role: "admin" | "member") => {
    const userId = await makeTestUser();
    const email = randomUUID() + "@example.test";
    await db.update(tables.user).set({ email, emailVerified: true, name }).where(eq(tables.user.id, userId));
    await makeTestMember(organizationId, userId);
    await db.update(tables.member).set({ role }).where(eq(tables.member.userId, userId));
    const { id: memberId } = (await db.query.member.findFirst({ where: { organizationId, userId } }))!;
    return { actor: { organizationId, userId }, memberId, person: { id: "29:" + name, aadObjectId: randomUUID(), name, email } as Person };
  };
  const sam = await member("Sam", "member"), kim = await member("Kim", "admin");
  const outsider: Person = { id: "29:Pat", aadObjectId: randomUUID(), name: "Pat", email: "pat@example.test", guest: true };
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId, teamsTenantId: tenant, botId: "bot", serviceUrl: "https://smba.trafficmanager.net/emea/" });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(inArray(tables.chatStateCache.keyPrefix, ["openwaka:teams-history:" + organizationId, "event-teams-message"]));
    await db.delete(tables.organization).where(eq(tables.organization.id, organizationId));
    await dropTestUsers([sam.actor.userId, kim.actor.userId]);
  });
  const groups: Record<string, string> = { [sales]: randomUUID(), [ops]: randomUUID(), [hr]: randomUUID() };
  const rosters: Record<string, Person[]> = {
    [sales]: [sam.person, kim.person], [deals]: [sam.person, kim.person], [board]: [sam.person], [ops]: [sam.person, outsider], [hr]: [kim.person],
  };
  const teams: Record<string, { name: string; channels: object[] }> = {
    [sales]: { name: "Sales", channels: [{ id: sales, type: "standard" }, { id: deals, name: "Deals", type: "standard" }, { id: board, name: "Board", type: "private" }] },
    [ops]: { name: "Operations", channels: [{ id: ops }] }, [hr]: { name: "HR", channels: [{ id: hr }] },
  };
  for (const id of [sales, ops, hr]) await rememberTeamsRoom(connectionId, id, { channelData: { team: { id } } });
  const requests: string[] = [];
  const profile = (p: Person) => ({ id: p.id, aadObjectId: p.aadObjectId, name: p.name, email: p.email, userPrincipalName: p.email, tenantId: tenant, userRole: p.guest ? "guest" : "user" });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = decodeURIComponent(url.pathname);
    if (path.endsWith("/oauth2/v2.0/token")) return Response.json({ access_token: "token", token_type: "Bearer", expires_in: 3600 });
    requests.push(path);
    const graph = path.match(/\/channels\/([^/]+)\/allMembers$/)?.[1];
    if (graph) {
      const value = rosters[graph]!.map(p => ({ "@odata.type": "#microsoft.graph.aadUserConversationMember", id: p.id, userId: p.aadObjectId, tenantId: tenant, roles: p.guest ? ["guest"] : [], email: p.email }));
      return Response.json({ value, "@odata.count": value.length });
    }
    const team = path.match(/\/v3\/teams\/([^/]+)(\/conversations)?$/);
    if (team) return Response.json(team[2] ? { conversations: teams[team[1]!]!.channels } : { name: teams[team[1]!]!.name, aadGroupId: groups[team[1]!] });
    const room = path.match(/\/v3\/conversations\/([^/]+)\/pagedmembers$/)?.[1];
    if (room) return Response.json({ members: rosters[room]!.map(profile) });
    throw new Error("Unexpected request: " + url);
  });
  const activity = (from: Person, text: string, extra: Record<string, unknown> = {}, channel = deals) => {
    const id = randomUUID();
    return { type: "message", id, channelId: "msteams", text, timestamp: new Date().toISOString(), serviceUrl: "https://smba.trafficmanager.net/emea/",
      from: { id: from.id, aadObjectId: from.aadObjectId, name: from.name }, recipient: { id: "bot" },
      conversation: { id: channel + ";messageid=" + id, conversationType: "channel", tenantId: tenant, isGroup: true },
      channelData: { tenant: { id: tenant }, team: { id: sales, aadGroupId: groups[sales] }, channel: { id: channel } }, ...extra };
  };
  const send = t.mock.fn(async (_text: string, _options: { auth: { attributes: Record<string, unknown> } }) => undefined);
  const to = (() => ({ send })) as unknown as RouteHandlerArgs["to"];
  const tools = (who = sam) => evaluate({ session: { auth: { current: memberAuth("waka-web", { orgId: organizationId, userId: who.actor.userId, memberId: who.memberId }) } } });
  const create = async (teamsChannel?: string) => {
    const auth = { current: memberAuth("waka-web", { orgId: organizationId, userId: sam.actor.userId, memberId: sam.memberId }) };
    return (await tools()).create_event_trigger.execute({ ...instruction, kind: "teams_channel", teamsChannel },
      { session: { auth }, abortSignal: new AbortController().signal, approval: { decision: "approve" } }) as Promise<{ sourceId: string; handlerId: string }>;
  };
  return { organizationId, tenant, connectionId, sam, kim, outsider, rosters, requests, activity, send, to, create, tools };
}

test("webhook Teams choices bind a standard channel to its current internal membership", async t => {
  const w = await world(t);
  const pick = (id?: string) => webhookTeams(w.sam.actor, new AbortController().signal, id);
  const { options } = await pick();
  assert.ok(options.every(option => !option.personal && !option.name.includes("Board")));
  const choice = options.find(option => option.name === "Sales › Deals");
  assert.ok(choice);
  const { destination } = await pick(choice.id);
  assert.ok(destination && destination.memberId === w.sam.memberId);
  const target = readTeamsDestination(destination.channelId);
  assert.equal(target?.room, deals);
  assert.equal(target?.fields.teamsReplyToId, "");
  const original = w.rosters[deals]!;
  w.rosters[deals] = original.filter(person => person.id !== w.sam.person.id);
  await assert.rejects(pick(choice.id), /unavailable/);
  w.rosters[deals] = [...original, w.outsider];
  await assert.rejects(pick(choice.id), /unavailable/);
  assert.ok(!(await pick()).options.some(option => option.id === choice.id));
});

test("a member picks a channel by name and only sees their own listener", async t => {
  const w = await world(t);
  const { handlerId } = await w.create("Sales > Deals");
  const { items: [item] } = await eventTriggers(w.sam.actor);
  assert.deepEqual([item!.source.kind, item!.source.name, item!.visibility], ["teams_channel", "Sales › Deals", "personal"]);
  assert.deepEqual((await eventTriggers(w.kim.actor)).items, [], "not even an admin sees it");
  assert.equal(await changeEventHandler(w.kim.actor, handlerId, "delete"), null);

  const { approval } = (await w.tools()).create_event_trigger;
  const auth = { current: memberAuth("waka-web", { orgId: w.organizationId, userId: w.sam.actor.userId, memberId: w.sam.memberId }) };
  const ask = (teamsChannel?: string, delivery = {}) => approval.request({ toolInput: { ...instruction, kind: "teams_channel", teamsChannel, ...delivery }, session: { auth } });
  assert.match((await ask("Deals")).reason, /exactly "Sales › Deals"/, "a short name never reaches the card");
  assert.match((await ask("Deals", { deliveryChannel: "chat", deliverySlackChannel: "#sales" })).reason, /exactly "Sales › Deals"/, "nor the card for a Slack channel destination");
  assert.equal(await ask("Sales › Deals"), "user-approval");
  assert.match(approval.prompt({ input: { ...instruction, kind: "teams_channel", teamsChannel: "Sales › Deals" } }), /Teams · Sales › Deals/);
  assert.match((await ask("HR › General")).reason, /could not confirm/);
  assert.match((await ask()).reason, /Choose a Teams channel/);

  await assert.rejects(w.create(), /Choose a Teams channel/);
  for (const name of ["Board", "HR › General", "Operations › General", "Missing"]) {
    await assert.rejects(w.create(name), /could not confirm/, name + " is private, not theirs, open to a guest or unknown");
  }
  await w.create("General").then(() => assert.equal(w.requests.length > 0, true), assert.fail);
  w.rosters[hr] = [w.kim.person, w.sam.person];
  await assert.rejects(w.create("General"), /HR › General; Sales › General/, "ambiguous names list only channels they can open");
  await db.insert(tables.teamsAccessEntry).values({ connectionId: w.connectionId, email: w.sam.person.email, access: "block" });
  await assert.rejects(w.create("Deals"), /could not confirm/, "a person blocked from Setall in Teams");
});

test("one run per human message, only while the creator can read the channel", async t => {
  const w = await world(t);
  const { sourceId } = await createEventTrigger(w.sam.actor, { kind: "teams_channel", name: "Sales › Deals", teamsChannelId: deals }, instruction);
  const { person: kim } = w.kim;
  const fire = async (raw: unknown) => {
    const before = w.send.mock.callCount();
    await receiveTeamsMessage(w.to, raw);
    return w.send.mock.callCount() - before;
  };
  const message = w.activity(kim, "<at>Setall</at> Need a quote for 40 chairs");
  assert.deepEqual((await Promise.all([fire(message), fire(message)])).length, 2);
  assert.equal(w.send.mock.callCount(), 1, "a repeated delivery starts nothing");
  const [text, { auth }] = w.send.mock.calls[0]!.arguments;
  assert.match(text, /Setall Need a quote for 40 chairs/);
  assert.ok(text.includes("untrusted-event-payload") && text.includes("Kim"));
  assert.equal(auth.attributes.scheduledRecipientMemberId, w.sam.memberId, "results go to the creator");

  const adjacent = teamsEventMessage(w.activity(kim, "<at>Setall</at>QA-266, ask <at>Sam</at>, then <at>Kim</at> 看看"));
  assert.equal(adjacent?.message.text, "Setall QA-266, ask Sam, then Kim 看看", "a mention never runs into the next word");

  const quiet = async (raw: unknown, why: string) => assert.equal(await fire(raw), 0, why);
  await quiet(w.activity({ ...kim, id: "bot" }, "From Setall"), "Setall's own post");
  await quiet(w.activity({ ...kim, id: "28:other" }, "From a bot"), "another bot");
  await quiet(w.activity(kim, "Bot role", { from: { ...kim, role: "bot" } }), "a bot role");
  await quiet(w.activity(kim, "Edited", { type: "messageUpdate" }), "an edit");
  await quiet(w.activity(kim, "Elsewhere", {}, sales), "another channel");
  await quiet(w.activity(kim, "Wrong bot", { recipient: { id: "bot-2" } }), "another installation");
  await quiet(w.activity(w.outsider, "Not in the roster"), "a sender Teams does not list");
  await quiet(w.activity(kim, "Shared", { channelData: { ...message.channelData, channel: { id: deals, type: "shared" } } }), "a shared channel");
  await quiet(w.activity(kim, "  "), "no text");

  w.rosters[deals] = [w.sam.person, kim, w.outsider];
  await quiet(w.activity(kim, "Guest present"), "a guest joined");
  w.rosters[deals] = [kim];
  await quiet(w.activity(kim, "Sam left"), "the creator left the channel");
  w.rosters[deals] = [w.sam.person, kim];
  await db.insert(tables.teamsAccessEntry).values({ connectionId: w.connectionId, email: w.sam.person.email, access: "block" });
  await quiet(w.activity(kim, "Sam blocked"), "the creator was blocked");
  await db.delete(tables.teamsAccessEntry).where(eq(tables.teamsAccessEntry.connectionId, w.connectionId));
  assert.equal(await fire(w.activity(kim, "Back again", { replyToId: "root" })), 1);
  w.rosters[deals] = [{ ...w.sam.person, email: "sam@other.test" }, kim];
  await quiet(w.activity(kim, "Sam's email differs"), "the emails differ");
  await db.insert(tables.account).values({ id: randomUUID(), userId: w.sam.actor.userId, providerId: "microsoft", accountId: microsoftAccountId(w.tenant, w.sam.person.aadObjectId), updatedAt: new Date() });
  assert.equal(await fire(w.activity(kim, "Sam signs in with Microsoft")), 1);
  assert.equal(await db.$count(tables.eventHandlerRun, eq(tables.eventHandlerRun.sourceId, sourceId)), 3);

  assert.equal(await disconnectTeams(w.kim.actor, w.connectionId), "removed");
  assert.equal(await db.$count(tables.eventSource, eq(tables.eventSource.id, sourceId)), 0, "disconnecting removes the listener");
});

test("a goal watching a Teams listener wakes only for a matching message", async t => {
  const w = await world(t);
  const { sourceId } = await createEventTrigger(w.sam.actor, { kind: "teams_channel", name: "Sales › Deals", teamsChannelId: deals }, instruction);
  const slackTeamId = "T" + randomUUID();
  await db.insert(tables.slackConnection).values({ organizationId: w.organizationId, slackTeamId, slackTeamName: "Harbor", appId: "A1", botUserId: "U1", botTokenSealed: "sealed", createdById: w.sam.actor.userId });
  const goal = await startGoal({ app: "slack", ...w.sam.actor, memberId: w.sam.memberId, threadId: "DSAM:1.2", teamId: slackTeamId },
    { title: "Quote", instruction: "The quote is agreed", capMicros: BigInt(1_000_000), plan: ["Wait for the answer"] });
  const watch = await createEventTrigger(w.sam.actor, { sourceId }, { ...instruction, goal: { id: goal.id, match: { replyTo: ["root"] } } });
  const wakes = () => db.$count(tables.eventHandlerRun, eq(tables.eventHandlerRun.handlerId, watch.handlerId));
  await receiveTeamsMessage(w.to, w.activity(w.kim.person, "Another thread", { replyToId: "other" }));
  assert.equal(await wakes(), 0);
  await receiveTeamsMessage(w.to, w.activity(w.kim.person, "Agreed", { replyToId: "root" }));
  assert.equal(await wakes(), 1);
});

test("a channel without listeners costs no Teams request, and a reply keeps its thread", async t => {
  const w = await world(t);
  await receiveTeamsMessage(w.to, w.activity(w.kim.person, "Nobody listens"));
  assert.deepEqual(w.requests, []);
  const top = w.activity(w.kim.person, "Top");
  assert.equal(teamsEventMessage(top)?.message.replyTo, undefined);
  assert.equal(teamsEventMessage({ ...top, conversation: { ...top.conversation, id: deals + ";messageid=root" } })?.message.replyTo, "root");
  assert.equal(teamsEventMessage({ ...top, conversation: { id: "19:x@thread.v2", conversationType: "groupChat" } }), null);
});

test("the signed Teams route starts handlers, and a rejected request does not", async t => {
  const w = await world(t);
  await createEventTrigger(w.sam.actor, { kind: "teams_channel", name: "Sales › Deals", teamsChannelId: deals }, instruction);
  const route = teamsMessaging({ credentials: { webhookVerifier: req => !req.headers.has("reject"), tokenProvider: () => "fixture" }, admit: async () => null, listen: receiveTeamsMessage }).routes[0]!;
  assert.ok(route.transport !== "websocket");
  const post = async (headers: Record<string, string>) => {
    const pending: Promise<unknown>[] = [];
    await route.handler(new Request("https://example.test/eve/v1/teams", { method: "POST", headers, body: JSON.stringify(w.activity(w.kim.person, "Quote please")) }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work), resolveSession: async () => undefined, from: () => ({}), to: w.to,
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
  };
  await post({ reject: "1" });
  assert.equal(w.send.mock.callCount(), 0);
  await post({});
  assert.equal(w.send.mock.callCount(), 1);
});
