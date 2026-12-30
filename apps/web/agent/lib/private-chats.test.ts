import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, privateChatPrefix, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import { sessions } from "eve/server";

import hook from "../hooks/private-chats";
import { privateTranscript, readPrivateChats } from "./private-chats";
import { telegramAuth } from "./telegram-auth";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

type Member = { orgId: string; userId: string; memberId: string };

async function fixture(t: TestContext) {
  const orgId = randomUUID(), people = [randomUUID(), randomUUID()] as const;
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID(), WAKA_FLAG_NATIVE_CLIENT: orgId });
  const [member, teammate] = people.map((userId) => ({ orgId, userId, memberId: randomUUID() })) as [Member, Member];
  const telegramUserId = String(Date.now()) + String(Math.floor(Math.random() * 1000)), boundAt = new Date();
  await db.insert(tables.user).values(people.map((id) => ({ id, email: id + "@example.test", emailVerified: true, name: "Planner" })));
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.member).values([member, teammate].map(({ memberId, userId }) => ({ id: memberId, organizationId: orgId, userId, role: "member" })));
  await db.insert(tables.telegramBinding).values({ memberId: member.memberId, telegramUserId, boundAt });
  const recorded = new Map<string, object[]>();
  t.mock.method(sessions, "attach", (id: string) => ({ id, async *stream() {
    if (!recorded.has(id)) throw new Error("session data is gone");
    yield* recorded.get(id)!;
  } }));
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(inArray(tables.chatStateCache.keyPrefix, [member, teammate].map((who) => privateChatPrefix(who.memberId))));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, [...people]));
  });
  const telegram = (extra: Record<string, string> = {}) => telegramAuth({ ...member, boundAt } as Parameters<typeof telegramAuth>[0], telegramUserId, extra);
  let line = 0;
  /** One turn as Eve records it: who sent what, and the reply. */
  async function turn(sessionId: string, said: string, replied: string, auth: SessionAuthContext = telegram(), parent?: object) {
    const events = recorded.get(sessionId) ?? [];
    recorded.set(sessionId, events);
    const turnId = `turn_${events.length}`, deliveryId = `d_${events.length}`;
    const follows = events.findLast((event) => (event as { type: string }).type === "turn.started") as { data: { turnId: string } } | undefined;
    const at = new Date(Date.UTC(2026, 11, 24, 0, ++line)).toISOString();
    const add = (type: string, data: object, scope?: object) => events.push({ type, data, scope, meta: { position: { line: events.length, index: 0 }, at } });
    add("delivery.admitted", { deliveryId, principal: { id: auth.principalId, type: auth.principalType, issuer: auth.issuer } });
    add("turn.started", { turnId, follows: follows?.data.turnId });
    add("delivery.consumed", { deliveryId, turnId, parts: [{ kind: "text", text: said }] });
    await hook.events!["turn.started"]!({ data: { turnId } } as never, { session: { id: sessionId, parent, auth: { current: auth } } } as never);
    add("content.completed", { partId: "p" + turnId, runId: "r" + turnId, kind: "text", phase: "narration", value: "Looking it up" }, { turnId });
    add("content.completed", { partId: "q" + turnId, runId: "r" + turnId, kind: "text", phase: "reply", value: replied }, { turnId });
    return at;
  }
  const rows = () => db.select().from(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, privateChatPrefix(member.memberId)));
  return { member, teammate, telegram, turn, rows };
}

test("a member carries on with what they and Setall said in Telegram, without the prompts of scheduled runs", async (t) => {
  const f = await fixture(t);
  await f.turn("tg", "Quote 500 boxes for Northwind", "Drafted at $4.20 a box.");
  await f.turn("tg", "[Scheduled task] Check stock", "Stock lasts 6 days.", f.telegram({ scheduledOccurrenceId: "run" }));
  const at = await f.turn("tg", "Make it $4.05", "Done, $4.05 a box.");
  assert.deepEqual(await readPrivateChats(f.member), { unreadable: 0, chats: [{
    app: "telegram", lastActivityAt: at, earlierMessagesLeftOut: false,
    messages: [
      { from: "member", text: "Quote 500 boxes for Northwind" }, { from: "waka", text: "Drafted at $4.20 a box." },
      { from: "waka", text: "Stock lasts 6 days." },
      { from: "member", text: "Make it $4.05" }, { from: "waka", text: "Done, $4.05 a box." },
    ],
  }] });
  const [row] = await f.rows();
  assert.doesNotMatch(JSON.stringify(row), /Northwind|4\.05|"tg"/);
});

test("nobody else reads the chat, and unlinking or ending it closes it", async (t) => {
  const f = await fixture(t);
  await f.turn("tg", "Quote 500 boxes", "Drafted.");
  assert.deepEqual(await readPrivateChats(f.teammate), { chats: [], unreadable: 0 });
  // The same person in another team.
  assert.deepEqual(await readPrivateChats({ ...f.member, orgId: randomUUID() }), { chats: [], unreadable: 1 });
  // Linking again starts a new chat.
  await db.update(tables.telegramBinding).set({ boundAt: new Date(Date.now() + 1000) }).where(eq(tables.telegramBinding.memberId, f.member.memberId));
  assert.deepEqual(await readPrivateChats(f.member), { chats: [], unreadable: 1 });
  await hook.events!["session.ended"]!({} as never, { session: { id: "tg", auth: { current: f.telegram() } } } as never);
  assert.deepEqual(await f.rows(), []);
});

test("channels, web chat, subagents, scheduled runs and teams without the Setall app are never remembered", async (t) => {
  const f = await fixture(t);
  const slack = { slackTeamId: "T1", slackUserId: "U1" };
  process.env.WAKA_FLAG_NATIVE_CLIENT = "another-team";
  await f.turn("tg", "a", "b");
  process.env.WAKA_FLAG_NATIVE_CLIENT = f.member.orgId;
  await f.turn("channel", "a", "b", memberAuth("waka-slack", f.member, { ...slack, slackThreadId: "C0123:1.2" }));
  await f.turn("web", "a", "b", memberAuth("waka-web", f.member, { webThreadId: `web:${f.member.memberId}:chat` }));
  await f.turn("scheduled", "a", "b", f.telegram({ scheduledOccurrenceId: "run" }));
  await f.turn("child", "a", "b", f.telegram(), { sessionId: "tg" });
  assert.deepEqual(await f.rows(), []);
  // The same Slack identity in a direct message is remembered, so the room is what kept the first one out.
  await f.turn("dm", "a", "b", memberAuth("waka-slack", f.member, { ...slack, slackThreadId: "D0123:1.2" }));
  assert.deepEqual((await f.rows()).map((row) => row.cacheKey.split(":")[0]), ["slack"]);
});

test("the app that is named is read, and the newest messages stay when there are too many", async (t) => {
  const f = await fixture(t);
  await f.turn("old", "An older chat", "Noted.");
  for (let i = 1; i <= 5; i++) await f.turn("new", `Question ${i}`, String(i).repeat(3_990));
  const { chats } = await readPrivateChats(f.member, "telegram");
  assert.equal(chats.length, 1);
  assert.equal(chats[0]!.earlierMessagesLeftOut, true);
  assert.equal(chats[0]!.messages.at(-1)!.text, "5".repeat(3_990));
  // 4 answers and the questions between them fit in 16,000 characters. A fifth answer does not.
  assert.deepEqual(chats[0]!.messages.filter((message) => message.from === "waka").map((message) => message.text[0]), ["2", "3", "4", "5"]);
  assert.deepEqual(await readPrivateChats(f.member, "whatsapp"), { chats: [], unreadable: 0 });
});

test("a Slack message is read as the member wrote it", () => {
  const wrap = (content: string, tag = "slack_message") => `<${tag}>\n<sender>\nid: U1\n</sender>\n<thread>\nthread_ts: 1.2\n</thread>\n<content>\n${content}\n</content>\n</${tag}>`;
  const said = (text: string) => privateTranscript([
    { type: "delivery.admitted", data: { deliveryId: "d", principal: { id: "u", type: "user" } } },
    { type: "turn.started", data: { turnId: "t" } },
    { type: "delivery.consumed", data: { deliveryId: "d", turnId: "t", parts: [{ kind: "text", text }] } },
  ] as never, { principalId: "u" }).map((message) => message.text);
  // A reply in a thread repeats the thread first.
  assert.deepEqual(said(`<slack_thread_context>\n${wrap("Earlier")}\n</slack_thread_context>\n\n${wrap("Quote for\nNorthwind")}`), ["Quote for\nNorthwind"]);
  assert.deepEqual(said(wrap("Make it 600", "slack_message_edit")), ["Make it 600"]);
  assert.deepEqual(said("Plain <content> stays"), ["Plain <content> stays"]);
});
