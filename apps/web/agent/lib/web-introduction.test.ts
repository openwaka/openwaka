import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import type { Locale } from "../../lib/locale";
import { approvalIntroduction, webIntroduction, welcomeWithoutCredits } from "./web-introduction";
import { communitySlackUrl } from "../../lib/community";
import { GET as openCommunity } from "../../app/api/community/route";

after(() => db.$client.end());

test("approval introductions quote bounded plain tasks, use real grants and the applicant language", async t => {
  const { parseMarkdown, toPlainText } = await import("chat");
  t.mock.property(process, "env", { ...process.env, WAKA_CREDIT_USD: "0.01", WAKA_COMMUNITY_SLACK_URL: "" });
  const { orgId, userId } = await createTeam(t);
  const member = { orgId, userId, name: "Camila Silva" };
  assert.equal(await approvalIntroduction(member), null);
  const [application] = await db.insert(tables.earlyAccessApplication).values({
    email: `${userId}@example.com`, company: "Example", role: "operations", companySize: "2-10", companyKind: "agency",
    chatApps: [], tools: [], firstTask: "<script>alert(1)</script> **bold** [link](https://example.test)\n    # heading", locale: "en", sourcePage: "direct",
    status: "approved", reviewedAt: new Date(), claimedAt: new Date(), claimedUserId: userId, organizationId: orgId,
  }).returning();
  t.after(async () => { await db.delete(tables.earlyAccessApplication).where(eq(tables.earlyAccessApplication.id, application.id)); });
  const welcome = (await approvalIntroduction(member))!;
  assert.match(welcome, /Hi Camila,/);
  assert.match((await approvalIntroduction({ ...member, name: userId }))!, /^Hi, I’m Setall/);
  assert.doesNotMatch(welcome, /received|community/);
  assert.equal(openCommunity().status, 404);
  const ast = parseMarkdown(welcome);
  assert.ok(toPlainText(ast).includes("<script>alert(1)</script> **bold** [link](https://example.test)"));
  assert.doesNotMatch(JSON.stringify(ast), /"type":"(?:html|strong|heading|code)"/);
  assert.equal(await approvalIntroduction({ ...member, userId: "another-member" }), null);
  await db.insert(tables.creditGrant).values({ organizationId: orgId, source: "early_access", amountMicros: BigInt(200_000_000), remainingMicros: BigInt(200_000_000) });
  process.env.WAKA_COMMUNITY_SLACK_URL = "https://join.slack.com/example";
  assert.match((await approvalIntroduction(member))!, /20,000 credits/);
  assert.match((await approvalIntroduction(member))!, /\[Help and feedback\]\(\/api\/community\)/);
  assert.equal(openCommunity().headers.get("location"), "https://join.slack.com/example");
  process.env.WAKA_COMMUNITY_SLACK_URL = "https://join.slack.com/renewed";
  assert.equal(openCommunity().headers.get("location"), "https://join.slack.com/renewed");
  for (const [locale, expected] of [["zh", "你好"], ["pt-BR", "Olá"], ["de", "Hallo"]]) {
    await db.update(tables.earlyAccessApplication).set({ locale, firstTask: "" }).where(eq(tables.earlyAccessApplication.id, application.id));
    assert.ok((await approvalIntroduction({ ...member, name: "" }))!.startsWith(expected));
  }
  await db.update(tables.earlyAccessApplication).set({ firstTask: "界".repeat(1100) }).where(eq(tables.earlyAccessApplication.id, application.id));
  assert.equal(((await approvalIntroduction(member))!.match(/界/g) ?? []).length, 1000);
  for (const url of ["", "http://join.slack.com/test", "javascript:alert(1)", "https://name:secret@join.slack.com/test"]) {
    assert.equal(communitySlackUrl({ NODE_ENV: "test", WAKA_COMMUNITY_SLACK_URL: url }), null);
  }
  assert.equal(communitySlackUrl({ NODE_ENV: "test", WAKA_COMMUNITY_SLACK_URL: "https://join.slack.com/new" }), "https://join.slack.com/new");
});

async function createTeam(t: test.TestContext, options: { orgName?: string; wakaName?: string } = {}) {
  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  await db.insert(tables.user).values({ id: userId, name: "Camila", email: `${userId}@example.com`, emailVerified: true });
  await db.insert(tables.organization).values({
    id: orgId,
    name: options.orgName ?? "Loja Sol",
    slug: `web-intro-${orgId.slice(0, 8)}`,
    ...(options.wakaName ? { wakaName: options.wakaName } : {}),
  });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "owner" });
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  return { orgId, userId, memberId };
}

test("webIntroduction names active connected apps and MCP servers and omits expired ones", async (t) => {
  const { orgId, userId, memberId } = await createTeam(t, { orgName: "Northwind Shop" });
  await db.insert(tables.connection).values([
    {
      organizationId: orgId,
      provider: "shopify",
      accountLabel: "Northwind Main",
      connectedByUserId: userId,
      connectedAccountId: "ca-shopify",
      providerConfigId: "pc-shopify",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "meta_ads",
      accountLabel: "Meta Ads Account",
      connectedByUserId: userId,
      connectedAccountId: "ca-meta",
      providerConfigId: "pc-meta",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "gmail",
      accountLabel: "camila@example.com",
      ownerMemberId: memberId,
      connectedByUserId: userId,
      connectedAccountId: "ca-gmail",
      providerConfigId: "pc-gmail",
      remoteUserId: userId,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "stripe",
      accountLabel: "Old Stripe",
      connectedByUserId: userId,
      connectedAccountId: "ca-stripe",
      providerConfigId: "pc-stripe",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "expired",
    },
  ]);
  await db.insert(tables.mcpServer).values({
    organizationId: orgId,
    name: "Inventory MCP",
    url: "https://mcp.example.test/inv",
    enabled: true,
  });

  const prompt = await webIntroduction(
    { orgId, userId, name: "Camila", locale: "en" },
    { NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "test-key" },
  );

  assert.match(prompt, /Active integrations already connected and ready to use right now:/);
  assert.match(prompt, /Shopify \("Northwind Main", team\)/);
  assert.match(prompt, /Meta Ads \("Meta Ads Account", team\)/);
  assert.match(prompt, /Gmail \("camila@example\.com", personal\)/);
  assert.match(prompt, /Inventory MCP \(MCP\)/);
  assert.doesNotMatch(prompt, /Old Stripe/);
  assert.match(prompt, /Do not invent any live figures/);
  assert.match(prompt, /strictly under 65 words \(never exceed 75 words\)/);
});

test("webIntroduction groups multiple accounts per service and caps greeting list when many integrations are connected", async (t) => {
  const { orgId, userId } = await createTeam(t, { orgName: "Mega Corp" });
  const providers = ["github", "gmail", "hubspot", "linear", "notion", "shopify", "stripe"];
  await db.insert(tables.connection).values([
    {
      organizationId: orgId,
      provider: "shopify",
      accountLabel: "Shop US",
      connectedByUserId: userId,
      connectedAccountId: "ca-shopify-1",
      providerConfigId: "pc-shopify",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "shopify",
      accountLabel: "Shop EU",
      connectedByUserId: userId,
      connectedAccountId: "ca-shopify-2",
      providerConfigId: "pc-shopify",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    },
    ...providers
      .filter((p) => p !== "shopify")
      .map((provider, idx) => ({
        organizationId: orgId,
        provider,
        accountLabel: `${provider}-main`,
        connectedByUserId: userId,
        connectedAccountId: `ca-${idx}`,
        providerConfigId: `pc-${idx}`,
        remoteUserId: orgId,
        remoteProjectId: "proj",
        status: "active" as const,
      })),
  ]);
  await db.insert(tables.mcpServer).values({
    organizationId: orgId,
    name: "Warehouse MCP",
    url: "https://mcp.example.test/wh",
    enabled: true,
  });

  const prompt = await webIntroduction(
    { orgId, userId, name: "Camila", locale: "en" },
    { NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "test-key" },
  );

  assert.match(prompt, /Shopify \(2 team accounts\)/);
  assert.match(prompt, /\+2 more\./);
  assert.match(prompt, /Highlight three of these connected apps \(mentioning that more are connected, while staying within the word limit\)/);
});

test("webIntroduction localizes role and avoids English coworker leakage in non-English locales", async (t) => {
  const { orgId, userId } = await createTeam(t, { orgName: "Studio Verde" });
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "test-key" };

  const expected: Record<Locale, { role: string; chatApps: string }> = {
    en: { role: "AI coworker", chatApps: "the Chat apps page" },
    zh: { role: "AI 同事", chatApps: "聊天应用" },
    "pt-BR": { role: "colega de IA", chatApps: "Apps de mensagens" },
    de: { role: "KI-Kollege", chatApps: "Chat-Apps" },
  };

  for (const [locale, copy] of Object.entries(expected) as [Locale, { role: string; chatApps: string }][]) {
    const prompt = await webIntroduction({ orgId, userId, name: "Camila", locale }, env);
    assert.match(prompt, /Connected external apps and MCP servers: none\./);
    assert.match(prompt, /list three brief, concrete/);
    assert.match(prompt, /three examples in one sentence.*up to six words each/);
    assert.match(prompt, /Briefly note that no external apps are connected yet/);
    assert.ok(prompt.includes(`"${copy.role}"`), `${locale} prompt should include localized role ${copy.role}`);
    assert.match(prompt, /immediately actionable rather than conditional/);
    assert.match(prompt, /No headings and no closing question\./);
    if (locale !== "en") {
      assert.doesNotMatch(prompt, /team's "AI coworker"/);
    }
    if (locale === "pt-BR") {
      assert.match(prompt, /natural Brazilian Portuguese/);
      assert.match(prompt, /do not mix in English words such as "coworker"/);
    }
    // Chat apps line appears when Telegram/WhatsApp/Slack is configured; check helper contract via env.
    const withTelegram = await webIntroduction(
      { orgId, userId, name: "Camila", locale },
      { ...env, TELEGRAM_BOT_TOKEN: "123:abc" },
    );
    assert.ok(withTelegram.includes(`(see ${copy.chatApps})`), `${locale} prompt should use ${copy.chatApps}`);
  }
});

test("a team without credits gets a fixed welcome, with a Billing link for admins only", async (t) => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "No credits", slug: orgId, wakaName: "Nova" });
  t.after(() => db.delete(tables.organization).where(eq(tables.organization.id, orgId)));
  const member = { orgId, name: "Ada [x](https://example.test)", role: "admin", locale: "en" as Locale };
  const admin = await welcomeWithoutCredits(member);
  assert.match(admin, /^Hi Ada xhttps:\/\/example\.test, I'm Nova, /);
  assert.match(admin, /\[Get credits in Billing\]\(\/billing\)/);
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    assert.match(await welcomeWithoutCredits({ ...member, locale }), /\]\(\/billing\)/);
    const text = await welcomeWithoutCredits({ ...member, role: "member", locale });
    assert.match(text, /Nova/);
    assert.doesNotMatch(text, /billing/);
  }
});
