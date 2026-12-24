import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, openRequestPrefix, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import type { InteractionRequest } from "eve/events";
import { sessions } from "eve/server";

import hook from "../hooks/open-requests";
import { answerOpenRequest, openRequestsOf } from "./open-requests";
import { telegramAuth } from "./telegram-auth";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { registerInProcessRuntime } = requireEve("#execution/hosts.js");
after(() => db.$client.end());

const options = [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }];
const invite: InteractionRequest = { kind: "approval", prompt: "Send this invitation?\nTo: supplier@example.test", options };

async function fixture(t: TestContext) {
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID() });
  const orgId = randomUUID(), people = [randomUUID(), randomUUID()] as const;
  const [member, teammate] = people.map((userId) => ({ orgId, userId, memberId: randomUUID() })) as [Member, Member];
  const telegramUserId = String(Date.now()) + String(Math.floor(Math.random() * 1000)), boundAt = new Date();
  await db.insert(tables.user).values(people.map((id) => ({ id, email: id + "@example.test", emailVerified: true, name: "Planner" })));
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.member).values([member, teammate].map(({ memberId, userId }) => ({ id: memberId, organizationId: orgId, userId, role: "member" })));
  await db.insert(tables.telegramBinding).values({ memberId: member.memberId, telegramUserId, boundAt });
  const sessionId = "session-" + randomUUID();
  const events: object[] = [];
  t.mock.method(sessions, "attach", (id: string) => ({ id, async *stream() { if (id === sessionId) yield* events; } }));
  const submitted: { sessionId: string; command: { auth: object; payload: unknown } }[] = [];
  t.after(registerInProcessRuntime({
    async dispatchSession(input: typeof submitted[number]) {
      submitted.push(input);
      return { status: "accepted", sessionId: input.sessionId };
    },
  }));
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(inArray(tables.chatStateCache.keyPrefix, [member, teammate].map((who) => openRequestPrefix(who.memberId))));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, [...people]));
  });
  const telegram = (extra: Record<string, string> = {}) => telegramAuth({ ...member, boundAt } as Parameters<typeof telegramAuth>[0], telegramUserId, extra);
  async function open(interactionId: string, request = invite, auth: object = telegram()) {
    const data = { interactionId, request, subject: { callId: "call-" + interactionId } };
    events.push({ type: "interaction.opened", data });
    await hook.events!["interaction.opened"]!({ data } as never, { session: { id: sessionId, auth: { current: auth } } } as never);
  }
  const press = (key: string, optionId = "approve", who = member) => answerOpenRequest(who, { key, optionId });
  return { member, teammate, sessionId, events, submitted, telegram, open, press };
}
type Member = { orgId: string; userId: string; memberId: string };

test("a request from a private Telegram chat is answered with that chat's identity and none of an earlier press's terms", async (t) => {
  const f = await fixture(t);
  await f.open("a", invite, f.telegram({ alwaysApprove: "old", budgetInteraction: "old", budgetMicros: "5000000", batchInteraction: "old", batchSelection: "ALL" }));
  const [item, ...rest] = await openRequestsOf(f.member);
  assert.deepEqual(rest, []);
  assert.equal(item?.platform, "telegram");
  assert.equal(item.request.prompt, invite.prompt);
  assert.equal(await f.press(item.key, "deny"), true);
  assert.equal(f.submitted.length, 1);
  assert.equal(f.submitted[0]!.sessionId, f.sessionId);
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
  assert.equal(items.length, 2);
  const keyOf = (id: string) => items.find((item) => item.interactionId === id)!.key;
  // The session is what counts, even before the hook clears the row.
  f.events.push({ type: "interaction.settled", data: { interactionId: "a", outcome: "accepted" } });
  assert.deepEqual((await openRequestsOf(f.member)).map((item) => item.interactionId), ["b"]);
  assert.equal(await f.press(keyOf("a")), false);
  await hook.events!["interaction.settled"]!({ data: { interactionId: "a" } } as never, { session: { id: f.sessionId } } as never);
  const rows = await db.select().from(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, openRequestPrefix(f.member.memberId)));
  assert.deepEqual(rows.map((row) => row.cacheKey), [keyOf("b")]);
  assert.doesNotMatch(rows[0]!.value, /supplier|session-/);
  // Linking again starts a new chat, so the old one's requests stay closed.
  await db.update(tables.telegramBinding).set({ boundAt: new Date(Date.now() + 1000) }).where(eq(tables.telegramBinding.memberId, f.member.memberId));
  assert.deepEqual(await openRequestsOf(f.member), []);
  assert.equal(await f.press(keyOf("b")), false);
  assert.deepEqual(f.submitted, []);
});

test("a batch and a shortened request are listed but answered only on their own card", async (t) => {
  const f = await fixture(t);
  await f.open("batch", { ...invite, prompt: "Send 2 emails?\n- One\n- Two" });
  await f.open("shortened", { ...invite, prompt: "Make this change?\nvalues:\n│ Mon │ 7\nFirst 1 of 9 rows." });
  const items = await openRequestsOf(f.member);
  assert.equal(items.length, 2);
  for (const { key } of items) assert.equal(await f.press(key), false);
  assert.deepEqual(f.submitted, []);
});

test("shared rooms, web chat, scheduled runs and questions are never listed", async (t) => {
  const f = await fixture(t);
  await f.open("channel", invite, memberAuth("waka-slack", f.member, { slackThreadId: "C0123:1.2", slackTeamId: "T1", slackUserId: "U1" }));
  await f.open("web", invite, memberAuth("waka-web", f.member, { webThreadId: `web:${f.member.memberId}:chat` }));
  await f.open("scheduled", invite, f.telegram({ scheduledOccurrenceId: "run" }));
  await f.open("question", { ...invite, kind: "question" });
  const rows = await db.select().from(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, openRequestPrefix(f.member.memberId)));
  assert.deepEqual(rows, []);
  // The same Slack identity in a direct message is listed, so the room is what keeps the first one out.
  await f.open("dm", invite, memberAuth("waka-slack", f.member, { slackThreadId: "D0123:1.2", slackTeamId: "T1", slackUserId: "U1" }));
  assert.deepEqual((await openRequestsOf(f.member)).map((item) => item.platform), ["slack"]);
});
