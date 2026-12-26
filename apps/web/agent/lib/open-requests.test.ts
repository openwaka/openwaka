import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, privateChatPrefix, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import type { InteractionRequest } from "eve/events";
import { sessions } from "eve/server";

import { withDetails } from "@waka/protocol/approval-details";
import { shownPartLine } from "@waka/protocol/shown-part";
import type { ActivityChannel } from "../../lib/activity";
import { clearWaitingApprovals, listWaitingApprovals } from "../../lib/waiting-approvals";
import privateChats from "../hooks/private-chats";
import { goalWakeIssuerPrefix } from "./goal-auth";
import { answerOpenRequest, openRequestsOf, waitingRequest } from "./open-requests";
import { privateChatSender } from "./private-chats";
import { closeScheduledBudget, showScheduledBudget } from "./scheduled-budget";
import { askedStep } from "./scheduled-step-fixture";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { telegramAuth } from "./telegram-auth";
import { sameInteractiveRequester } from "./tool-support";
import { approvalWaits } from "./waiting-approvals";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { registerInProcessRuntime } = requireEve("#execution/hosts.js");
after(() => db.$client.end());

const WHATSAPP = {
  WHATSAPP_PHONE_NUMBER_ID: "1000001", WHATSAPP_DISPLAY_NUMBER: "15550001111", WHATSAPP_ACCESS_TOKEN: "test",
  WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test", WHATSAPP_AI_REGION_RESTRICTION: "false",
};
const options = [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }];
const invite: InteractionRequest = { kind: "approval", prompt: "Send this invitation?\nTo: supplier@example.test", options };

async function fixture(t: TestContext) {
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID(), WAKA_FLAG_NATIVE_CLIENT: "1", ...WHATSAPP });
  const orgId = randomUUID(), people = [randomUUID(), randomUUID()] as const;
  const [member, teammate] = people.map((userId) => ({ orgId, userId, memberId: randomUUID() })) as [Member, Member];
  const telegramUserId = String(Date.now()) + String(Math.floor(Math.random() * 1000)), boundAt = new Date();
  await db.insert(tables.user).values(people.map((id) => ({ id, email: id + "@example.test", emailVerified: true, name: "Planner" })));
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.member).values([member, teammate].map(({ memberId, userId }) => ({ id: memberId, organizationId: orgId, userId, role: "member" })));
  await db.insert(tables.telegramBinding).values({ memberId: member.memberId, telegramUserId, boundAt });
  const recorded = new Map<string, object[]>();
  t.mock.method(sessions, "attach", (id: string) => ({ id, async *stream() { yield* recorded.get(id) ?? []; } }));
  const submitted: { sessionId: string; command: { auth: SessionAuthContext; payload: unknown } }[] = [];
  t.after(registerInProcessRuntime({
    async dispatchSession(input: typeof submitted[number]) {
      submitted.push(input);
      return { status: "accepted", sessionId: input.sessionId };
    },
  }));
  t.after(async () => {
    await clearWaitingApprovals({ orgId });
    await db.delete(tables.chatStateCache).where(inArray(tables.chatStateCache.keyPrefix, [member, teammate].map((who) => privateChatPrefix(who.memberId))));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, [...people]));
  });
  const telegram = (extra: Record<string, string> = {}) => telegramAuth({ ...member, boundAt } as Parameters<typeof telegramAuth>[0], telegramUserId, extra);
  const slack = (slackThreadId: string) => memberAuth("waka-slack", member, { slackThreadId, slackTeamId: "T1", slackUserId: "U1" });
  const record = (sessionId: string, type: string, data: object) => recorded.set(sessionId, [...recorded.get(sessionId) ?? [], { type, data }]);
  /** A turn that asks. The chat app's channel saves the card once it is posted. */
  async function open(interactionId: string, { request = invite, auth = telegram(), channel = "telegram", sessionId = "telegram" }: {
    request?: InteractionRequest; auth?: SessionAuthContext; channel?: ActivityChannel; sessionId?: string;
  } = {}) {
    const session = { id: orgId + sessionId, auth: { current: auth } };
    await privateChats.events!["turn.started"]!({ data: {} } as never, { session } as never);
    record(session.id, "interaction.opened", { interactionId, request });
    await approvalWaits(session, { interactionId, channel, title: request.prompt });
  }
  const press = (key: string, optionId = "approve", who = member) => answerOpenRequest(who, { key, optionId });
  return { member, teammate, telegramSession: orgId + "telegram", record, submitted, telegram, slack, open, press };
}
type Member = { orgId: string; userId: string; memberId: string };

test("a request from a private Telegram chat is answered with that chat's identity and none of an earlier press's terms", async (t) => {
  const f = await fixture(t);
  await f.open("a", { auth: f.telegram({ alwaysApprove: "old", budgetInteraction: "old", budgetMicros: "5000000", batchInteraction: "old", batchSelection: "ALL" }) });
  const [item, ...rest] = await openRequestsOf(f.member);
  assert.deepEqual(rest, []);
  assert.equal(item?.platform, "telegram");
  assert.equal(item.request.prompt, invite.prompt);
  assert.doesNotMatch(item.key, /telegram/);
  assert.equal(await f.press(item.key, "deny"), true);
  assert.equal(f.submitted.length, 1);
  assert.equal(f.submitted[0]!.sessionId, f.telegramSession);
  assert.deepEqual(f.submitted[0]!.command.auth, f.telegram());
  assert.deepEqual(f.submitted[0]!.command.payload, { answers: [{ interactionId: "a", optionId: "deny" }] });
});

test("only the requester sees and answers a request, and only with an answer it offers", async (t) => {
  const f = await fixture(t);
  await f.open("a");
  const [item] = await openRequestsOf(f.member);
  assert.deepEqual(await openRequestsOf(f.teammate), []);
  assert.equal(await f.press(item!.key, "approve", f.teammate), false);
  // The same person in another team.
  assert.equal(await f.press(item!.key, "approve", { ...f.member, orgId: randomUUID() }), false);
  assert.equal(await f.press(item!.key, "always"), false);
  assert.deepEqual(f.submitted, []);
});

test("a settled request, a replaced turn and an unlinked chat app close the request", async (t) => {
  const f = await fixture(t);
  await f.open("a");
  await f.open("b");
  const items = await openRequestsOf(f.member);
  assert.deepEqual(items.map((item) => item.interactionId).sort(), ["a", "b"]);
  // The session is what counts, even before the hook clears the cards.
  f.record(f.telegramSession, "interaction.settled", { interactionId: "a", outcome: "accepted" });
  assert.deepEqual((await openRequestsOf(f.member)).map((item) => item.interactionId), ["b"]);
  f.record(f.telegramSession, "turn.settled", {});
  assert.deepEqual(await openRequestsOf(f.member), []);
  // Linking again starts a new chat, so the old one's requests stay closed.
  await f.open("c");
  const [last] = await openRequestsOf(f.member);
  assert.equal(last?.interactionId, "c");
  await db.update(tables.telegramBinding).set({ boundAt: new Date(Date.now() + 1000) }).where(eq(tables.telegramBinding.memberId, f.member.memberId));
  assert.deepEqual(await openRequestsOf(f.member), []);
  for (const { key } of [...items, last]) assert.equal(await f.press(key), false);
  assert.deepEqual(f.submitted, []);
});

test("a long conversation is read from its end, and in full only when the end says nothing about the request", async () => {
  const reply = Array.from({ length: 5_000 }, () => ({ type: "content.delta", data: {} })), lines: object[] = [...reply];
  let read = 0;
  const session = { async *stream({ startIndex = 0 }) { for (const line of lines.slice(startIndex)) { read++; yield line; } } } as unknown as Parameters<typeof waitingRequest>[0];
  lines.push({ type: "interaction.opened", data: { interactionId: "a", request: invite } });
  assert.equal(await waitingRequest(session, "a"), invite);
  assert.ok(read < 1_000, `read ${read} lines`);
  // The turn can go on beside the card.
  lines.push(...reply);
  assert.equal(await waitingRequest(session, "a"), invite);
  assert.equal(await waitingRequest(session, "b"), undefined);
  lines.push({ type: "interaction.settled", data: { interactionId: "a" } });
  read = 0;
  assert.equal(await waitingRequest(session, "a"), undefined);
  assert.ok(read < 1_000, `read ${read} lines`);
});

test("a batch, a shortened request and a long review are listed but answered only in their own chat", async (t) => {
  const f = await fixture(t);
  await f.open("batch", { request: { ...invite, prompt: "Send 2 emails?\n- One\n- Two" } });
  await f.open("shortened", { request: { ...invite, prompt: "Make this change?\nvalues:\n│ Mon │ 7\nFirst 1 of 9 rows." } });
  await f.open("long", { request: { ...invite, prompt: withDetails(["To:\n1. supplier@example.test"], "Send this invitation?\nThe message above shows everything: 1 recipient.") } });
  const items = await openRequestsOf(f.member);
  assert.equal(items.length, 3);
  for (const { key } of items) assert.equal(await f.press(key), false);
  assert.deepEqual(f.submitted, []);
});

test("an old WhatsApp request is answered only in WhatsApp, where that reopens the 24 hours its result needs", async (t) => {
  const f = await fixture(t);
  const waUserId = "55119" + String(Date.now()).slice(-8);
  await db.insert(tables.whatsappBinding).values({ memberId: f.member.memberId, waUserId, boundAt: new Date(), teamNumber: WHATSAPP.WHATSAPP_DISPLAY_NUMBER });
  await f.open("whatsapp", { auth: whatsappAuth(f.member, { waUserId }), channel: "whatsapp", sessionId: "whatsapp" });
  await f.open("telegram");
  const lastWrote = (hours: number) => db.update(tables.chatStateCache).set({ updatedAt: new Date(Date.now() - hours * 3_600_000) })
    .where(eq(tables.chatStateCache.keyPrefix, privateChatPrefix(f.member.memberId)));
  const request = async (platform: string) => (await openRequestsOf(f.member)).find((item) => item.platform === platform)!;
  await lastWrote(23.5);
  assert.equal(await f.press((await request("whatsapp")).key), false);
  assert.equal(await f.press((await request("telegram")).key), true);
  await lastWrote(22.5);
  assert.equal(await f.press((await request("whatsapp")).key), true);
});

test("cards from shared rooms, web chat and scheduled runs are never listed", async (t) => {
  const f = await fixture(t);
  await f.open("channel", { auth: f.slack("C0123:1.2"), channel: "slack", sessionId: "channel" });
  await f.open("web", { auth: memberAuth("waka-web", f.member, { webThreadId: `web:${f.member.memberId}:chat` }), channel: "web", sessionId: "web" });
  await f.open("scheduled", { auth: f.telegram({ scheduledOccurrenceId: "run" }) });
  // Activity lists the first two, so the private chat is what the app goes by.
  assert.equal((await listWaitingApprovals(f.member.orgId, f.member.userId)).length, 2);
  assert.deepEqual(await openRequestsOf(f.member), []);
  // The same Slack identity in a direct message is listed, so the room is what keeps the first one out.
  await f.open("dm", { auth: f.slack("D0123:1.2"), channel: "slack", sessionId: "dm" });
  assert.deepEqual((await openRequestsOf(f.member)).map((item) => [item.platform, item.interactionId]), [["slack", "dm"]]);
});

test("a step that an automation asks about in a chat app is listed with its card's answers and answered as its button does", async (t) => {
  const workspace = await slackWorkspace(t), { session } = (await scheduledToolsContext(workspace, "DCREATOR:123.456", "personal")).ctx;
  const recorded: object[] = [], respond = t.mock.method(sessions, "respond", async () => ({}));
  t.mock.method(sessions, "attach", (id: string) => ({ id, async *stream() { yield* recorded; } }));
  /** The run asks, and Slack shows the card. */
  const ask = async (about?: Parameters<typeof askedStep>[1]) => {
    const step = await askedStep(session, about);
    t.after(() => closeScheduledBudget(step.interactionId));
    recorded.push(step.opened);
    await showScheduledBudget(session, step.interactionId, async () => {}, step.opened.data);
    return step;
  };
  const listed = async () => (await openRequestsOf(workspace)).map(({ interactionId, platform, run, onCard, request }) => ({ interactionId, platform, run, onCard, options: request.options?.map((option) => [option.id, option.label]) }));
  const answers = () => respond.mock.calls.map(({ arguments: args }) => (args as unknown as [string, { interactionId: string; optionId: string; text: string }[], { auth: SessionAuthContext }]));

  const step = await ask();
  const waiting = [{ interactionId: step.interactionId, platform: "slack", run: (session.auth.current as SessionAuthContext).attributes.scheduledOccurrenceId, onCard: false,
    options: [["once", "Only this time"], ["always", "Always for this task"], ["dont-allow", "Don't allow"]] }];
  assert.deepEqual(await listed(), waiting);
  // A run that goes on with the private chat shares its session. The person who writes there is not the run.
  process.env.WAKA_FLAG_NATIVE_CLIENT = "1";
  const writes = workspace.makeContext("DCREATOR").session.auth.current;
  await privateChats.events!["turn.started"]!({ data: {} } as never, { session: { id: session.id, auth: { current: writes } } } as never);
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, privateChatPrefix(workspace.memberId))));
  assert.ok(await privateChatSender(workspace, "slack", session.id));
  assert.deepEqual(await listed(), waiting);
  const { key } = (await openRequestsOf(workspace))[0]!;
  assert.equal(await answerOpenRequest(workspace, { key, optionId: "approve" }), false, "Eve's own answers are not on the card");
  const stranger = { ...workspace, userId: randomUUID() };
  assert.deepEqual([await openRequestsOf(stranger), await answerOpenRequest(stranger, { key, optionId: "once" })], [[], false]);
  assert.equal(respond.mock.callCount(), 0);
  assert.equal(await answerOpenRequest(workspace, { key, optionId: "always" }), true);
  const [sessionId, [answer], { auth }] = answers()[0]!;
  assert.deepEqual([sessionId, answer], [session.id, { interactionId: step.interactionId, optionId: "approve", text: "always" }]);
  // The tool takes the answer only from the run's own identity with the mark that its creator pressed a button.
  assert.deepEqual([auth.issuer, auth.attributes.scheduledAnswer, auth.attributes.scheduledChoice], [session.auth.current!.issuer, step.interactionId, "always"]);
  assert.equal(await answerOpenRequest(workspace, { key, optionId: "dont-allow" }), false, "the first answer counts");
  assert.equal(respond.mock.callCount(), 1);
  recorded.push(step.settled("always"));
  assert.deepEqual(await listed(), []);

  // Slack's card opens the whole message, and the app cannot.
  const long = await ask({ always: false, review: "Everything", body: "The beginning\n" + shownPartLine("en") });
  assert.deepEqual((await listed()).map((item) => [item.interactionId, item.onCard]), [[long.interactionId, true]]);
  assert.equal(await answerOpenRequest(workspace, { key: (await openRequestsOf(workspace))[0]!.key, optionId: "once" }), false);
});

test("a goal's request in a direct message is answered by the person who writes there, as Slack does", async (t) => {
  const f = await fixture(t);
  const owner = f.slack("D0123:1.2");
  const wake = { ...owner, issuer: goalWakeIssuerPrefix(owner.attributes)! + "wake", attributes: { ...owner.attributes, threadId: "D0123:1.2",
    goalId: "goal", scheduledContextMode: "conversation", scheduledSegmentId: "segment", scheduledOccurrenceId: "wake" } };
  // The goal began in this chat, and wakes in its session later.
  await f.open("earlier", { auth: owner, channel: "slack", sessionId: "dm" });
  await f.open("goal", { auth: wake, channel: "slack", sessionId: "dm" });
  const item = (await openRequestsOf(f.member)).find((item) => item.interactionId === "goal");
  assert.equal(await f.press(item!.key), true);
  assert.deepEqual(f.submitted[0]!.command.auth, owner);
  assert.ok(sameInteractiveRequester(wake, f.submitted[0]!.command.auth));
});
