import assert from "node:assert/strict";
import { test } from "node:test";
import { db, startTelegramBinding, tables, telegramMemberOf } from "@waka/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { storeTelegramConnectCallback, setConnectCallbackDeliveryForTests } from "../../lib/chat-connect-callback";
import type { TelegramMessage } from "eve/channels/telegram";

import { telegramIntake } from "./telegram-intake";

const message: TelegramMessage = {
  chat: { type: "private", id: "998877001" },
  from: { id: "998877001", isBot: false },
  messageId: "1",
  text: "hello",
  caption: "",
  attachments: [],
  raw: {},
};

test("an unlinked private Telegram sender gets a console link", async () => {
  assert.deepEqual(await telegramIntake(message, { NODE_ENV: "test", BETTER_AUTH_URL: "https://waka.example" }), {
    reply: "To chat with Waka, link your Telegram account from Chat apps first.\nhttps://waka.example/login?next=%2Fchannels",
  });
});

test("Telegram ignores groups and bot senders before resolving bindings", async () => {
  assert.equal(await telegramIntake({ ...message, chat: { type: "supergroup", id: "-1001" } }), null);
  assert.equal(await telegramIntake({ ...message, from: { id: message.chat.id, isBot: true } }), null);
});

test("Telegram confirms the destination before moving the link and resuming the connect callback", async (t) => {
  const sender = randomUUID();
  const send = (text: string) => telegramIntake({ ...message, text, chat: { type: "private", id: sender }, from: { id: sender, isBot: false } });
  async function member(name: string, emailVerified: boolean) {
    const id = randomUUID();
    await db.insert(tables.user).values({ id, name, email: id + "@example.com", emailVerified });
    await db.insert(tables.organization).values({ id, name, slug: id });
    await db.insert(tables.member).values({ id, userId: id, organizationId: id, role: "member" });
    t.after(async () => {
      await db.delete(tables.organization).where(eq(tables.organization.id, id));
      await db.delete(tables.user).where(eq(tables.user.id, id));
    });
    return id;
  }
  const first = await member("Source", true);
  const second = await member("Destination", false);
  const events = captureProductEvents(t);
  const start = async (id: string) => send("/start " + (await startTelegramBinding(id)).code);
  assert.deepEqual(await start(first), { reply: "Linked to Waka for Source. You can chat here now." });
  const connected = await events.next();
  assert.deepEqual([connected.event, connected.distinct_id], ["waka_channel_connected", first]);
  assert.deepEqual(ownProperties(connected), { source: "agent", product: "waka", org_id: first, channel: "telegram" });
  assert.deepEqual(await start(second), { reply: "Verify your email in Waka before linking Telegram." });
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, second));
  const { code, expiresAt } = await startTelegramBinding(second);
  const deliveries: unknown[] = [];
  setConnectCallbackDeliveryForTests(async (_url, params) => { deliveries.push(params); return "delivered"; });
  t.after(() => setConnectCallbackDeliveryForTests(null));
  await storeTelegramConnectCallback(code, "https://callback.example.test", second, expiresAt);
  const prompt = await send("/start " + code);
  assert.ok(prompt && "reply" in prompt);
  for (const part of ["Source", "Destination", second + "@example.com", "/confirm_move"]) assert.ok(prompt.reply.includes(part));
  assert.equal((await telegramMemberOf(sender))?.memberId, first);
  assert.deepEqual(deliveries, []);
  await events.none();
  assert.deepEqual(await send("/confirm_move"), { reply: "Linked to Waka for Destination. You can chat here now." });
  assert.equal((await telegramMemberOf(sender))?.memberId, second);
  await send("/confirm_move");
  assert.deepEqual(deliveries, [{ outcome: "connected", connection: second }]);
  assert.equal((await events.next()).distinct_id, second);
  await events.none();
});
