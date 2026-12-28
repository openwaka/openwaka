import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";

import telegram from "../channels/telegram";
import { connectAuthKey, instructionsLocale, signInInstructions } from "./connector-sign-in";
import { connectedAccount, parseConnectorSignIn, signInCard, signInEndedCard, signInEndedText, signInEnding, signInMember, signInRetryPage } from "./telegram-sign-in";

describe("Telegram connector sign-in card", () => {
  it("recognizes only connector sign-in names", () => {
    const name = connectAuthKey({ service: "github", scope: "personal", callId: "call_1" });
    assert.deepEqual(parseConnectorSignIn(name), { service: "github", scope: "personal" });
    assert.deepEqual(parseConnectorSignIn(connectAuthKey({ service: "gmail", scope: "team", connectionId: "c1", callId: "x" })), { service: "gmail", scope: "team", connectionId: "c1" });
    assert.deepEqual(parseConnectorSignIn(connectAuthKey({ service: "github", scope: "personal", chooseScope: true, callId: "x" })), { service: "github", scope: "choose" });
    assert.equal(parseConnectorSignIn("mcp:linear"), null);
    assert.equal(parseConnectorSignIn("connector:github:admin:new:abc"), null);
    assert.equal(parseConnectorSignIn(undefined), null);
  });

  it("asks in the member's language with a link button", () => {
    const card = signInCard({ locale: "zh", scope: "personal", service: "GitHub", url: "https://openwaka.com/connect/t" });
    assert.match(card.text, /^🔗 <b>连接你的 GitHub 账号<\/b>/);
    assert.match(card.text, /<i>链接 1 小时内有效/);
    assert.equal(card.parse_mode, "HTML");
    assert.deepEqual(card.reply_markup.inline_keyboard, [[{ text: "🔐 连接 GitHub", url: "https://openwaka.com/connect/t" }]]);
    assert.match(signInCard({ locale: "en", scope: "team", service: "Gmail", url: "u" }).text, /sign in to the web app with your own account/);
    assert.match(signInCard({ locale: "pt-BR", scope: "personal", service: "Gmail", url: "u" }).text, /Conecte sua conta Gmail/);
  });

  it("escapes names in HTML text but not in the button", () => {
    const card = signInCard({ locale: "en", scope: "personal", service: "A<b>&", url: "u" });
    assert.match(card.text, /A&lt;b&gt;&amp;/);
    assert.equal(card.reply_markup.inline_keyboard[0]?.[0]?.text, "🔐 Connect A<b>&");
  });

  it("turns into a connected card without the button", () => {
    const card = signInEndedCard({ locale: "zh", scope: "personal", service: "GitHub", ending: "connected", account: { label: "octocat", scope: "personal" } });
    assert.equal(card.text, "✅ <b>GitHub 已连接</b>\noctocat · 个人账号\n正在接着处理你刚才的请求…");
    assert.deepEqual(card.reply_markup, { inline_keyboard: [] });
    assert.equal(signInEndedCard({ locale: "en", scope: "team", service: "Gmail", ending: "connected" }).text,
      "✅ <b>Gmail connected</b>\nTeam account\nPicking up your request now…");
  });

  it("says why a sign-in ended without an account", () => {
    assert.equal(signInEnding("accepted"), "connected");
    assert.equal(signInEnding("expired"), "expired");
    // A newer message does not end a sign-in: its link still works.
    assert.equal(signInEnding("withdrawn"), "later");
    for (const outcome of ["declined", "interrupted", "abandoned"]) assert.equal(signInEnding(outcome), "cancelled");
    assert.equal(signInEnding("failed"), "failed");
    assert.equal(signInEnding("invalid"), "failed");
    const failed = signInEndedCard({ locale: "pt-BR", scope: "personal", service: "GitHub", ending: "failed", account: { label: "ignored", scope: "personal" } });
    assert.equal(failed.text, "⚠️ <b>Não foi possível conectar GitHub</b>\nDiga “tentar de novo” e eu envio um novo link.");
    assert.equal(signInEndedText({ locale: "zh", service: "Gmail", ending: "failed" }), "⚠️ 没能连上 Gmail\n跟我说「再试一次」，我就发新链接。");
    assert.equal(signInEndedText({ locale: "zh", service: "Gmail", ending: "later" }), "⏳ Gmail 还没连上\n我先看你的新消息。链接还能用，连好后我会在这里告诉你。");
  });

  it("links an expired or failed sign-in to the service's page and no other", () => {
    const member = { orgId: "org1", userId: "u" };
    for (const ending of ["failed", "expired"] as const) {
      const url = signInRetryPage(ending, "gmail", member);
      assert.match(url!, /\/connector\/gmail\?org=org1$/);
      const card = signInEndedCard({ locale: "en", scope: "personal", service: "Gmail", ending, url });
      assert.match(card.text, /Say “try again” and I'll send a new link\./);
      assert.deepEqual(card.reply_markup.inline_keyboard, [[{ text: "Open the Gmail page", url }]]);
    }
    for (const ending of ["connected", "cancelled", "later"] as const) assert.equal(signInRetryPage(ending, "gmail", member), null);
    assert.equal(signInRetryPage("failed", undefined, member), null);
  });

  it("shows the steps for linking a chat app instead of the connector text", () => {
    const card = signInCard({ locale: "de", scope: "choose", service: "WhatsApp", url: "u", instructions: "Scannen & senden" });
    assert.equal(card.text, "🔗 <b>WhatsApp verbinden</b>\n\nScannen &amp; senden");
  });

  it("tells which language a sign-in's instructions were written in", () => {
    const zh = signInInstructions({ locale: "zh", scope: "team", serviceName: "GitHub" });
    assert.equal(instructionsLocale(zh, "GitHub", "team"), "zh");
    assert.equal(instructionsLocale(signInInstructions({ locale: "pt-BR", scope: "personal", serviceName: "Gmail" }), "Gmail", "personal"), "pt-BR");
    assert.equal(instructionsLocale(zh, "GitHub", "personal"), null);
    const choose = signInInstructions({ locale: "de", scope: "personal", chooseScope: true, serviceName: "GitHub" });
    assert.match(choose, /das ganze Team/);
    assert.equal(instructionsLocale(choose, "GitHub", "choose"), "de");
    assert.equal(instructionsLocale("something else", "GitHub", "team"), null);
    assert.equal(instructionsLocale(undefined, "GitHub", "team"), null);
  });

  it("reads the member from the turn's auth", () => {
    assert.deepEqual(signInMember({ orgId: "o", userId: "u", memberId: "m" }), { orgId: "o", userId: "u" });
    assert.equal(signInMember({ orgId: "o", userId: null }), null);
    assert.equal(signInMember(undefined), null);
  });
});

describe("the account name on the connected card", () => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  const member = { orgId, userId };
  const target = { service: "github", scope: "personal" as const };
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
  const account = (label: string, updatedAt: Date, status = "active") => db.insert(tables.connection).values({
    id: randomUUID(), organizationId: orgId, provider: "github", accountLabel: label, status, ownerMemberId: memberId,
    remoteUserId: "remote", connectedAccountId: "ca", providerConfigId: "pc", remoteProjectId: "rp", createdAt: updatedAt, updatedAt,
  }).returning().then(([row]) => row!);
  const teamAccount = (label: string, updatedAt: Date) => db.insert(tables.connection).values({
    id: randomUUID(), organizationId: orgId, provider: "github", accountLabel: label, status: "active", remoteUserId: "r", updatedAt,
  });

  before(async () => {
    await db.insert(tables.user).values({ id: userId, name: "Mia", email: `${userId}@example.com` });
    await db.insert(tables.organization).values({ id: orgId, name: "Card Org", slug: `card-${orgId.slice(0, 8)}` });
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  });
  beforeEach(async () => {
    await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
  });
  after(async () => {
    await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
    await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
    await db.$client.end();
  });

  it("names the account this sign-in added", async () => {
    await account("old", minutesAgo(30));
    await account("new", minutesAgo(0));
    assert.deepEqual(await connectedAccount(member, target, minutesAgo(5)), { label: "new", scope: "personal" });
  });

  it("names the only account even when the sign-in left it unchanged", async () => {
    await account("only", minutesAgo(30));
    assert.deepEqual(await connectedAccount(member, target, minutesAgo(5)), { label: "only", scope: "personal" });
  });

  it("names no account when an existing one of several was picked again", async () => {
    await account("a", minutesAgo(30));
    await account("b", minutesAgo(20));
    assert.deepEqual(await connectedAccount(member, target, minutesAgo(5)), null);
  });

  it("skips accounts that are not active", async () => {
    await account("old", minutesAgo(30));
    await account("broken", minutesAgo(0), "expired");
    assert.deepEqual(await connectedAccount(member, target, minutesAgo(5)), { label: "old", scope: "personal" });
  });

  it("names the reconnected account by its ID", async () => {
    const mine = await account("mine", minutesAgo(30));
    await account("other", minutesAgo(0));
    assert.deepEqual(await connectedAccount(member, { ...target, connectionId: mine.id }, minutesAgo(5)), { label: "mine", scope: "personal" });
  });

  it("never names a team account on a personal sign-in", async () => {
    await teamAccount("team", new Date());
    assert.deepEqual(await connectedAccount(member, target, minutesAgo(5)), null);
  });

  it("finds the account in either scope when the scope was picked on the page", async () => {
    const choose = { service: "github", scope: "choose" as const };
    await account("mine", minutesAgo(30));
    assert.deepEqual(await connectedAccount(member, choose, minutesAgo(5)), { label: "mine", scope: "personal" });
    await teamAccount("shared", minutesAgo(1));
    assert.deepEqual(await connectedAccount(member, choose, minutesAgo(5)), { label: "shared", scope: "team" });
    // An existing one of several was used again, or two changed meanwhile.
    assert.equal(await connectedAccount(member, choose, minutesAgo(0)), null);
    assert.equal(await connectedAccount(member, choose, minutesAgo(40)), null);
  });

  it("keeps the Telegram button when the person writes something else before signing in", async () => {
    const adapter = Reflect.get(telegram, "adapter");
    const shown: { text: string; reply_markup: unknown }[] = [];
    const show = async (card: (typeof shown)[number]) => { shown.push(card); return { id: "7", ok: true }; };
    const context = {
      state: {}, session: { auth: { current: { attributes: { orgId, userId } } } },
      telegram: { chatId: "42", chatType: "private", post: show, request: (_method: string, card: (typeof shown)[number]) => show(card), async startTyping() {} },
    };
    const asked = { service: "github", scope: "personal" as const, callId: "call_1" };
    const signIn = { name: connectAuthKey(asked), displayName: "GitHub", url: "https://example.test/connect/t", instructions: signInInstructions({ ...asked, locale: "en", serviceName: "GitHub" }) };
    await adapter["interaction.opened"]({ data: { interactionId: "i2", subject: {}, request: { kind: "sign-in", prompt: "", signIn } } }, context);
    await adapter["interaction.settled"]({ data: { interactionId: "i2", outcome: "withdrawn" } }, context);
    assert.match(shown[1]!.text, /^⏳ <b>GitHub isn't connected yet<\/b>\nI'm answering your new message first\. The link still works/);
    assert.deepEqual(shown[1]!.reply_markup, shown[0]!.reply_markup);
  });

  it("shows the picked scope on the Telegram card from start to end", async () => {
    await account("mine", minutesAgo(30));
    const adapter = Reflect.get(telegram, "adapter");
    const shown: string[] = [];
    const context = {
      state: {}, session: { auth: { current: { attributes: { orgId, userId } } } },
      telegram: {
        chatId: "42", chatType: "private",
        async post(card: { text: string }) { shown.push(card.text); return { id: "7" }; },
        async request(_method: string, card: { text: string }) { shown.push(card.text); return { ok: true }; },
        async startTyping() {},
      },
    };
    const asked = { service: "github", scope: "personal" as const, chooseScope: true, callId: "call_1" };
    const signIn = { name: connectAuthKey(asked), displayName: "GitHub", url: "https://example.test/connect/t", instructions: signInInstructions({ ...asked, locale: "zh", serviceName: "GitHub" }) };
    await adapter["interaction.opened"]({ data: { interactionId: "i1", subject: {}, request: { kind: "sign-in", prompt: "", signIn } } }, context);
    await teamAccount("团队 GitHub", new Date(Date.now() + 1000));
    await adapter["interaction.settled"]({ data: { interactionId: "i1", outcome: "accepted" } }, context);
    assert.match(shown[0]!, /^🔗 <b>连接 GitHub<\/b>\n\n点下面的按钮，选好谁能用/);
    assert.equal(shown[1], "✅ <b>GitHub 已连接</b>\n团队 GitHub · 团队账号\n正在接着处理你刚才的请求…");
  });
});
