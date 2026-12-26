import assert from "node:assert/strict";
import { test } from "node:test";
import { db, startTelegramBinding, tables, telegramMemberOf } from "@waka/db";
import { eq } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { storeAppLinkCallback, setConnectCallbackDeliveryForTests } from "../../lib/chat-connect-callback";
import type { TelegramMessage } from "eve/channels/telegram";

import { LOCALES } from "../../lib/locale";
import { activeConnectedSummary } from "./connected-summary";
import { telegramAuth } from "./telegram-auth";
import { fileSender } from "../tools/send_file";
import { telegramIntake } from "./telegram-intake";
import { linkedWelcome } from "./chat-link-copy";

const sendFile = fileSender();
process.env.CHANNEL_SECRET_KEY = "telegram-intake-tests-only";
// The welcome after linking depends on the connector keys, which a local .env may set.
process.env.OOMOL_PROJECT_API_KEY = "";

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

test("someone who mentions Waka in a Telegram group learns once a day that it works in private chats", async (t) => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: randomUUID() });
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) =>
    String(args[0]).endsWith("/getMe") ? Response.json({ ok: true, result: { username: "TeamBot" } }) : original(...args));
  const chat = { type: "supergroup" as const, id: "-100" + randomUUID() };
  const say = (text: string, languageCode?: string, over: Partial<TelegramMessage> = {}) =>
    telegramIntake({ ...message, chat, text, from: { ...message.from!, languageCode }, ...over });
  assert.equal(await say("hello @TeamBotany and @other"), null);
  assert.equal(await say("@TeamBot hi", "en", { from: { id: "1", isBot: true } }), null);
  const both = await Promise.all([say("@teambot, was steht heute an?", "de"), say("/start@TeamBot", "de")]);
  assert.deepEqual(both.filter(Boolean), [{ reply: "Ich arbeite nur in privaten Chats. Schreiben Sie mir hier:\nhttps://t.me/TeamBot" }]);
  assert.equal(await say("@TeamBot again"), null);
  assert.deepEqual(await say("", "zh-hans", { chat: { type: "group", id: "-" + randomUUID() }, caption: "看看这个 @TeamBot" }),
    { reply: "我只在私聊里工作，请在这里和我对话：\nhttps://t.me/TeamBot" });
});

test("a wrong Telegram link code comes with the page that makes a new one", async () => {
  assert.deepEqual(await telegramIntake({ ...message, text: "/start wrong" }, { NODE_ENV: "test", BETTER_AUTH_URL: "https://waka.example" }), {
    reply: "This link code is wrong or expired. Get a new one in Waka.\nhttps://waka.example/login?next=%2Fchannels%3Fconnect%3Dtelegram",
  });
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
  assert.deepEqual(await start(first), { reply: linkedWelcome.en("Source"), welcome: { orgId: first, userId: first } });
  const connected = await events.next();
  assert.deepEqual([connected.event, connected.distinct_id], ["waka_channel_connected", first]);
  assert.deepEqual(ownProperties(connected), { source: "agent", product: "waka", org_id: first, channel: "telegram" });
  assert.deepEqual(await start(second), { reply: "Verify your email in Waka before linking Telegram." });
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, second));
  const { code, expiresAt } = await startTelegramBinding(second);
  const deliveries: unknown[] = [];
  setConnectCallbackDeliveryForTests(async (_url, params) => { deliveries.push(params); return "delivered"; });
  t.after(() => setConnectCallbackDeliveryForTests(null));
  await storeAppLinkCallback("telegram", createHash("sha256").update(code).digest("hex"), { callbackUrl: "https://callback.example.test", memberId: second }, expiresAt);
  const prompt = await send("/start " + code);
  assert.ok(prompt && "reply" in prompt);
  for (const part of ["Source", "Destination", second + "@example.com", "/confirm_move"]) assert.ok(prompt.reply.includes(part));
  assert.equal((await telegramMemberOf(sender))?.memberId, first);
  assert.deepEqual(deliveries, []);
  await events.none();
  await t.test("moving the link during staging prevents the document upload", async t => {
    const current = telegramAuth((await telegramMemberOf(sender))!, sender);
    t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: "123456:test" });
    const original = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) =>
      String(args[0]).endsWith("/getMe") ? Response.json({ ok: true, result: { username: "TeamBot" } }) : original(...args));
    assert.deepEqual(await send("/confirm_move@OtherBot"), { reply: "That command is addressed to a different bot." });
    assert.equal((await telegramMemberOf(sender))?.memberId, first);
    const { TelegramAdapter } = await import("@chat-adapter/telegram");
    const post = t.mock.method(TelegramAdapter.prototype, "postMessage", async () => { throw new Error("Unexpected upload"); });
    const path = "/workspace/report.txt";
    const ctx = {
      session: { auth: { current } }, channel: { metadata: { chatId: sender } }, abortSignal: new AbortController().signal,
      getSandbox: async () => ({
        run: async () => ({ exitCode: 0, stdout: path }),
        readFile: async () => {
          assert.deepEqual(await send("/confirm_move@tEAMbOT"), { reply: linkedWelcome.en("Destination"), welcome: { orgId: second, userId: second } });
          return new Response("private").body;
        },
      }),
    };
    await assert.rejects(async () => sendFile.execute({ path }, ctx as never), /no longer linked/);
    assert.equal(post.mock.callCount(), 0);
  });
  assert.equal((await telegramMemberOf(sender))?.memberId, second);
  assert.deepEqual(await send("/cancel_move"), { reply: "There is no pending move for this Telegram account." });
  assert.deepEqual(deliveries, [{ outcome: "connected", connection: second }]);
  const moved = await events.next();
  assert.deepEqual([moved.distinct_id, moved.properties.change_kind], [second, "relink"]);
  await events.none();
});

test("Telegram offers the last question of an unlinked sender once they link, and no command replaces it", async (t) => {
  const id = randomUUID(), sender = randomUUID();
  await db.insert(tables.user).values({ id, name: "Ana", email: id + "@example.com", emailVerified: true, locale: "de" });
  await db.insert(tables.organization).values({ id, name: "Bäckerei", slug: id });
  await db.insert(tables.member).values({ id, userId: id, organizationId: id, role: "member" });
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, id));
    await db.delete(tables.user).where(eq(tables.user.id, id));
  });
  const send = async (text: string) => {
    const intake = await telegramIntake({ ...message, text, chat: { type: "private", id: sender }, from: { id: sender, isBot: false, languageCode: "en" } });
    assert.ok(intake && "reply" in intake);
    return intake;
  };
  for (const text of ["Which orders are late?", "/start", "/start@TeamBot", "/start wrong", "/cancel_move", "ok"]) await send(text);
  const { offer, ...linked } = await send("/start " + (await startTelegramBinding(id)).code);
  assert.deepEqual(linked, { welcome: { orgId: id, userId: id }, reply: offer!.text + "\n" + offer!.hint });
  assert.equal(offer!.text, "Mit dem Team Bäckerei verknüpft. Sie haben geschrieben: „Which orders are late?“. Soll ich jetzt damit weitermachen?");
  assert.deepEqual([offer!.yes, offer!.no], ["Jetzt erledigen", "Nicht jetzt"]);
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
  assert.deepEqual(await send("/start " + (await startTelegramBinding(id)).code), { reply: linkedWelcome.de("Acme Ops"), welcome: { orgId: id, userId: id } });
  assert.ok(linkedWelcome.de("Acme Ops").startsWith("Mit Waka im Team Acme Ops verknüpft."));
  // A team reply language wins over the account language, as in conversations.
  await db.update(tables.organization).set({ replyLanguage: "zh" }).where(eq(tables.organization.id, id));
  assert.deepEqual(await send("/start"), { reply: "你的 Waka 账号已关联，现在可以在这里对话了。" });
});

test("the welcome after linking offers a sign-in link only where Waka can send one", async () => {
  const keys = { OOMOL_PERSONAL_API_KEY: "test-key", OOMOL_PROJECT_API_KEY: "test-key", OOMOL_PROJECT_ID: "project" };
  const lines = {
    en: ["say “connect Gmail”", "Connect your team's tools in Waka"], zh: ["直接说「连接 Gmail」", "在 Waka 里连上团队的工具后"],
    "pt-BR": ["diga “conectar Gmail”", "Conecte as ferramentas da equipe na Waka"], de: ["schreiben Sie „Gmail verbinden“", "Verbinden Sie in Waka die Tools Ihres Teams"],
  };
  for (const [missing, offered] of [[undefined, true], ["OOMOL_PERSONAL_API_KEY", false], ["OOMOL_PROJECT_API_KEY", false], ["OOMOL_PROJECT_ID", false]] as const) {
    const env = { NODE_ENV: "test", ...keys, ...(missing && { [missing]: "" }) } as NodeJS.ProcessEnv;
    const connected = await activeConnectedSummary({ orgId: randomUUID(), userId: randomUUID(), env });
    for (const locale of LOCALES) {
      const text = linkedWelcome[locale]("Acme", connected);
      assert.deepEqual(lines[locale].map(line => text.includes(line)), [offered, !offered], `${locale} without ${missing}`);
    }
  }
});

test("the Telegram welcome after linking lists active connected tools and MCP servers", async (t) => {
  const id = randomUUID();
  const sender = randomUUID();
  await db.insert(tables.user).values({ id, name: "Lin", email: id + "@example.com", emailVerified: true, locale: "zh" });
  await db.insert(tables.organization).values({ id, name: "Northwind", slug: id, replyLanguage: "zh" });
  await db.insert(tables.member).values({ id, userId: id, organizationId: id, role: "owner" });
  await db.insert(tables.connection).values({
    organizationId: id,
    provider: "meta_ads",
    accountLabel: "主广告账户",
    connectedByUserId: id,
    connectedAccountId: "ca-tg-meta",
    providerConfigId: "pc-meta",
    remoteUserId: id,
    remoteProjectId: "proj",
    status: "active",
  });
  await db.insert(tables.mcpServer).values({
    organizationId: id,
    name: "BI MCP",
    url: "https://mcp.example.test/bi",
    enabled: true,
  });
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, id));
    await db.delete(tables.user).where(eq(tables.user.id, id));
  });
  const code = (await startTelegramBinding(id)).code;
  const result = await telegramIntake(
    { ...message, text: `/start ${code}`, chat: { type: "private", id: sender }, from: { id: sender, isBot: false } },
    { NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "test-key" },
  );
  assert.ok(result && "reply" in result);
  assert.match(result.reply, /已连接可直接使用：Meta Ads \(主广告账户\)、BI MCP/);
  assert.doesNotMatch(result.reply, /在 Waka 里连上团队的工具后/);
});
