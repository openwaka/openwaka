import assert from "node:assert/strict";
import { test } from "node:test";
import { db, startTelegramBinding, tables, telegramMemberOf } from "@waka/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { storeTelegramConnectCallback, setConnectCallbackDeliveryForTests } from "../../lib/chat-connect-callback";
import type { TelegramMessage } from "eve/channels/telegram";

import { telegramIntake } from "./telegram-intake";
import { linkedWelcome } from "./chat-link-copy";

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
    reply: "To chat with Waka, link your Telegram account from Chat apps first.\nhttps://waka.example/login?next=%2Fchannels%3Fconnect%3Dtelegram",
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
  assert.deepEqual(await start(first), { reply: linkedWelcome.en("Source") });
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
  assert.deepEqual(await send("/confirm_move"), { reply: linkedWelcome.en("Destination") });
  assert.equal((await telegramMemberOf(sender))?.memberId, second);
  await send("/confirm_move");
  assert.deepEqual(deliveries, [{ outcome: "connected", connection: second }]);
  assert.equal((await events.next()).distinct_id, second);
  await events.none();
});

test("Telegram answers an unlinked sender in their Telegram app's language", async () => {
  assert.deepEqual(await telegramIntake({ ...message, from: { ...message.from!, languageCode: "zh-hans" } }, { NODE_ENV: "test", BETTER_AUTH_URL: "https://waka.example" }), {
    reply: "要和 Waka 对话，请先在「聊天应用」里关联你的 Telegram。\nhttps://waka.example/login?next=%2Fchannels%3Fconnect%3Dtelegram",
  });
});

test("the welcome after linking speaks the language Waka uses with the member", async (t) => {
  const id = randomUUID();
  const sender = randomUUID();
  await db.insert(tables.user).values({ id, name: "Lin", email: id + "@example.com", emailVerified: true, locale: "de" });
  await db.insert(tables.organization).values({ id, name: "  Acme \n Ops ", slug: id });
  await db.insert(tables.member).values({ id, userId: id, organizationId: id, role: "member" });
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, id));
    await db.delete(tables.user).where(eq(tables.user.id, id));
  });
  const send = (text: string, languageCode = "en") =>
    telegramIntake({ ...message, text, chat: { type: "private", id: sender }, from: { id: sender, isBot: false, languageCode } });
  // The account language wins over the Telegram app's language.
  assert.deepEqual(await send("/start " + (await startTelegramBinding(id)).code), { reply: linkedWelcome.de("Acme Ops") });
  assert.ok(linkedWelcome.de("Acme Ops").startsWith("Mit Waka im Team Acme Ops verknüpft."));
  // A team reply language wins over the account language, as in conversations.
  await db.update(tables.organization).set({ replyLanguage: "zh" }).where(eq(tables.organization.id, id));
  assert.deepEqual(await send("/start"), { reply: "你的 Waka 账号已关联，现在可以在这里对话了。" });
});
