import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import type { DynamicContext } from "eve/instructions";

import { invalidateSlackConnections } from "../../lib/slack-connection";
import { connectedContextInstruction } from "../instructions/connected-context";
import {
  MAX_GREETING_ITEMS,
  MAX_PROMPT_ITEMS,
  activeConnectedSummary,
  formatConnectedList,
  formatConnectedListForLocale,
  formatConnectedSummaryForPrompt,
  formatProviderName,
  sanitizeDisplayText,
} from "./connected-summary";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

function directDynamicContext(input: {
  authenticator: "waka-web" | "waka-telegram" | "waka-whatsapp" | "waka-imessage";
  orgId: string;
  memberId: string;
  userId: string;
  turnId?: string;
}): { ctx: DynamicContext; memoCalls: number[] } {
  const cache = new Map<string, unknown>();
  const memoCalls: number[] = [];
  const attributes: Record<string, string> = {
    orgId: input.orgId,
    memberId: input.memberId,
    userId: input.userId,
    ...(input.authenticator === "waka-telegram" ? { telegramChatId: "12345" } : {}),
    ...(input.authenticator === "waka-whatsapp" ? { waUserId: "5511999999999" } : {}),
    ...(input.authenticator === "waka-imessage" ? { imessageHandle: "+14155550199" } : {}),
  };
  const ctx = {
    session: {
      id: `sess-${randomUUID()}`,
      auth: {
        current: {
          authenticator: input.authenticator,
          principalType: "user",
          principalId: input.userId,
          attributes,
        },
      },
    },
    turn: { id: input.turnId ?? `turn-${randomUUID()}` },
    memo: async <T>(key: unknown, compute: () => Promise<T>) => {
      const serialized = JSON.stringify(key);
      if (cache.has(serialized)) return cache.get(serialized) as T;
      memoCalls.push(1);
      const value = await compute();
      cache.set(serialized, value);
      return value;
    },
  } as unknown as DynamicContext;
  return { ctx, memoCalls };
}

test("formatProviderName, sanitizeDisplayText and formatConnectedList normalize and cap output", () => {
  assert.equal(formatProviderName("shopify"), "Shopify");
  assert.equal(formatProviderName("meta_ads"), "Meta Ads");
  assert.equal(formatProviderName("custom_erp-sync"), "Custom Erp Sync");
  assert.equal(sanitizeDisplayText("  Line 1\nLine\t2\u0007  "), "Line 1 Line 2");
  assert.equal(sanitizeDisplayText("a".repeat(50), 10), "aaaaaaaaa…");

  const list = formatConnectedList(
    {
      accounts: [
        { provider: "shopify", serviceName: "Shopify", label: "Loja Sul", scope: "team" },
        { provider: "gmail", serviceName: "Gmail", label: "Gmail", scope: "personal" },
      ],
      mcpServers: ["Orders MCP", "CRM MCP"],
    },
    { includeScope: true, maxItems: 3 },
  );
  assert.equal(list, 'Shopify ("Loja Sul", team), Gmail (personal), Orders MCP (MCP), +1 more');
  assert.equal(formatConnectedSummaryForPrompt({ accounts: [], mcpServers: [] }), null);
});

test("connected summaries group multiple accounts per service, cap greetings at 6 per locale, and warn when prompt exceeds 24 items", () => {
  const manyShopifyAndOthers = {
    accounts: [
      ...Array.from({ length: 8 }, (_, index) => ({
        provider: "shopify",
        serviceName: "Shopify",
        label: `Store ${index + 1}`,
        scope: "team" as const,
      })),
      { provider: "meta_ads", serviceName: "Meta Ads", label: "Ads US", scope: "team" as const },
      { provider: "facebook_ads", serviceName: "Meta Ads", label: "Ads EU", scope: "personal" as const },
      { provider: "gmail", serviceName: "Gmail", label: "a@example.com", scope: "personal" as const },
      { provider: "gmail", serviceName: "Gmail", label: "b@example.com", scope: "personal" as const },
      { provider: "linear", serviceName: "Linear", label: "Eng", scope: "team" as const },
      { provider: "notion", serviceName: "Notion", label: "Docs", scope: "team" as const },
      { provider: "stripe", serviceName: "Stripe", label: "Billing", scope: "team" as const },
      { provider: "github", serviceName: "GitHub", label: "Org", scope: "team" as const },
    ],
    mcpServers: ["Ops MCP", "BI MCP"],
  };

  // Grouping prevents 8 Shopify stores from crowding out other services, and greeting list caps at MAX_GREETING_ITEMS (6).
  assert.equal(MAX_GREETING_ITEMS, 6);
  assert.equal(
    formatConnectedListForLocale(manyShopifyAndOthers, "en"),
    "Shopify (8 accounts), Meta Ads (2 accounts), Gmail (2 accounts), Linear (Eng), Notion (Docs), Stripe (Billing), +3 more",
  );
  assert.equal(
    formatConnectedListForLocale(manyShopifyAndOthers, "zh"),
    "Shopify（8 个账号）、Meta Ads（2 个账号）、Gmail（2 个账号）、Linear (Eng)、Notion (Docs)、Stripe (Billing) 等另外 3 项",
  );
  assert.equal(
    formatConnectedListForLocale(manyShopifyAndOthers, "pt-BR"),
    "Shopify (8 contas), Meta Ads (2 contas), Gmail (2 contas), Linear (Eng), Notion (Docs), Stripe (Billing) e mais 3",
  );
  assert.equal(
    formatConnectedListForLocale(manyShopifyAndOthers, "de"),
    "Shopify (8 Konten), Meta Ads (2 Konten), Gmail (2 Konten), Linear (Eng), Notion (Docs), Stripe (Billing) und 3 weitere",
  );

  // Per-turn prompt includes scope breakdown for grouped services and shows all 9 distinct services/MCPs (well under MAX_PROMPT_ITEMS = 24).
  assert.equal(MAX_PROMPT_ITEMS, 24);
  const prompt9 = formatConnectedSummaryForPrompt(manyShopifyAndOthers);
  assert.ok(prompt9);
  assert.match(prompt9, /Shopify \(8 team accounts\)/);
  assert.match(prompt9, /Meta Ads \(2 accounts: 1 team, 1 personal\)/);
  assert.match(prompt9, /Gmail \(2 personal accounts\)/);
  assert.match(prompt9, /Ops MCP \(MCP\), BI MCP \(MCP\)\./);
  assert.doesNotMatch(prompt9, /\+\d+ more/);

  // Above MAX_PROMPT_ITEMS (24), prompt truncates and explicitly warns not to assume unlisted services are unconnected.
  const hugeSummary = {
    accounts: Array.from({ length: 26 }, (_, index) => ({
      provider: `app_${String(index + 1).padStart(2, "0")}`,
      serviceName: `App ${String(index + 1).padStart(2, "0")}`,
      label: `Acct ${index + 1}`,
      scope: "team" as const,
    })),
    mcpServers: ["Zeta MCP", "Omega MCP"],
  };
  const prompt28 = formatConnectedSummaryForPrompt(hugeSummary);
  assert.ok(prompt28);
  assert.match(prompt28, /App 24 \("Acct 24", team\), \+4 more\./);
  assert.doesNotMatch(prompt28, /App 25/);
  assert.match(prompt28, /never assume an unlisted service is unconnected/);
  assert.match(prompt28, /call manual or integration_search to check the full list/);
});

test("activeConnectedSummary filters to active accounts, respects env gate, scope and enabled MCP servers", async (t) => {
  const orgId = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const memberA = randomUUID();
  const memberB = randomUUID();
  const unauthorizedId = randomUUID();
  await db.insert(tables.user).values([
    { id: userA, name: "Ana", email: `${userA}@example.com`, emailVerified: true },
    { id: userB, name: "Bruno", email: `${userB}@example.com`, emailVerified: true },
  ]);
  await db.insert(tables.organization).values({ id: orgId, name: "Shop Team", slug: `conn-sum-${orgId.slice(0, 8)}` });
  await db.insert(tables.member).values([
    { id: memberA, organizationId: orgId, userId: userA, role: "owner" },
    { id: memberB, organizationId: orgId, userId: userB, role: "member" },
  ]);
  await db.insert(tables.connection).values([
    {
      organizationId: orgId,
      provider: "shopify",
      accountLabel: "Loja Principal\nBR",
      connectedByUserId: userA,
      connectedAccountId: "ca-shopify",
      providerConfigId: "pc-shopify",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "meta_ads",
      accountLabel: "Meta Ads BR",
      connectedByUserId: userA,
      connectedAccountId: "ca-meta",
      providerConfigId: "pc-meta",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "stripe",
      accountLabel: "Expired Stripe",
      connectedByUserId: userA,
      connectedAccountId: "ca-expired",
      providerConfigId: "pc-stripe",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "expired",
    },
    {
      organizationId: orgId,
      provider: "gmail",
      accountLabel: "ana@example.com",
      ownerMemberId: memberA,
      connectedByUserId: userA,
      connectedAccountId: "ca-gmail-a",
      providerConfigId: "pc-gmail",
      remoteUserId: userA,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "notion",
      accountLabel: "Bruno Notes",
      ownerMemberId: memberB,
      connectedByUserId: userB,
      connectedAccountId: "ca-notion-b",
      providerConfigId: "pc-notion",
      remoteUserId: userB,
      remoteProjectId: "proj",
      status: "active",
    },
  ]);
  await db.insert(tables.mcpServer).values([
    { organizationId: orgId, name: "Warehouse MCP", url: "https://mcp.example.test/warehouse", enabled: true },
    { id: unauthorizedId, organizationId: orgId, name: "Unauthorized MCP", url: "https://mcp.example.test/pending", enabled: true, oauthCiphertext: "unreadable" },
    { organizationId: orgId, name: "Disabled MCP", url: "https://mcp.example.test/disabled", enabled: false },
  ]);
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userA));
    await db.delete(tables.user).where(eq(tables.user.id, userB));
  });

  const envOn: NodeJS.ProcessEnv = { NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "test-key" };
  const envOff: NodeJS.ProcessEnv = { NODE_ENV: "test" };

  // Without OOMOL_PERSONAL_API_KEY, connector accounts are skipped but enabled MCP servers still appear.
  const withoutConnectors = await activeConnectedSummary({ orgId, userId: userA, env: envOff });
  assert.deepEqual(withoutConnectors, { accounts: [], mcpServers: ["Warehouse MCP"], mcpSignIn: [{ id: unauthorizedId, name: "Unauthorized MCP" }] });

  // 1:1 scope for userA includes team active accounts + userA personal account + enabled MCP (no expired, no userB personal).
  const directA = await activeConnectedSummary({ orgId, userId: userA, env: envOn });
  assert.deepEqual(
    directA.accounts.map((a) => [a.serviceName, a.label, a.scope]),
    [
      ["Gmail", "ana@example.com", "personal"],
      ["Meta Ads", "Meta Ads BR", "team"],
      ["Shopify", "Loja Principal BR", "team"],
    ],
  );
  assert.deepEqual(directA.mcpServers, ["Warehouse MCP"]);

  // Shared channel scope (userId: null) excludes all personal accounts.
  const teamOnly = await activeConnectedSummary({ orgId, userId: null, env: envOn });
  assert.deepEqual(
    teamOnly.accounts.map((a) => [a.serviceName, a.scope]),
    [
      ["Meta Ads", "team"],
      ["Shopify", "team"],
    ],
  );
  assert.deepEqual(teamOnly.mcpServers, ["Warehouse MCP"]);

  // Personal-only scope excludes team connector accounts while keeping requester personal accounts.
  const personalOnly = await activeConnectedSummary({ orgId, userId: userA, personalOnly: true, env: envOn });
  assert.deepEqual(
    personalOnly.accounts.map((a) => [a.serviceName, a.label, a.scope]),
    [["Gmail", "ana@example.com", "personal"]],
  );
  assert.deepEqual(personalOnly.mcpServers, []);
});

test("connectedContextInstruction injects user-role summary across direct channels and enforces Slack room isolation", async (t) => {
  const previousKey = process.env.OOMOL_PERSONAL_API_KEY;
  process.env.OOMOL_PERSONAL_API_KEY = "test-key";
  t.after(() => {
    if (previousKey === undefined) delete process.env.OOMOL_PERSONAL_API_KEY;
    else process.env.OOMOL_PERSONAL_API_KEY = previousKey;
  });

  const { orgId, userId, memberId, makeContext, room } = await slackWorkspace(t);

  // Without accounts it only says which tools reach a service.
  const emptyWeb = directDynamicContext({ authenticator: "waka-web", orgId, memberId, userId });
  const withoutAccounts = JSON.stringify(await connectedContextInstruction(emptyWeb.ctx));
  assert.match(withoutAccounts, /Use integration_search and integration_describe/);
  assert.doesNotMatch(withoutAccounts, /Active integrations already connected/);

  await db.insert(tables.connection).values([
    {
      organizationId: orgId,
      provider: "shopify",
      accountLabel: "Flagship Store",
      connectedByUserId: userId,
      connectedAccountId: "ca-team-shopify",
      providerConfigId: "pc-shopify",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "gmail",
      accountLabel: "Private Inbox",
      ownerMemberId: memberId,
      connectedByUserId: userId,
      connectedAccountId: "ca-personal-gmail",
      providerConfigId: "pc-gmail",
      remoteUserId: userId,
      remoteProjectId: "proj",
      status: "active",
    },
  ]);
  await db.insert(tables.mcpServer).values({
    organizationId: orgId,
    name: "Reports MCP",
    url: "https://mcp.example.test/reports",
    enabled: true,
  });

  // Direct non-Slack channels (web, telegram, whatsapp, imessage) see team + personal + MCP in user role and memoize per turn.
  for (const authenticator of ["waka-web", "waka-telegram", "waka-whatsapp", "waka-imessage"] as const) {
    const { ctx, memoCalls } = directDynamicContext({ authenticator, orgId, memberId, userId });
    const first = await connectedContextInstruction(ctx);
    const second = await connectedContextInstruction(ctx);
    assert.ok(first);
    assert.equal(first.role, "user");
    assert.match(first.content, /Shopify \("Flagship Store", team\)/);
    assert.match(first.content, /Gmail \("Private Inbox", personal\)/);
    assert.match(first.content, /Reports MCP \(MCP\)/);
    assert.deepEqual(second, first);
    assert.equal(memoCalls.length, 1);
  }

  // Slack DM sees team + personal + MCP.
  const slackDm = await connectedContextInstruction(makeContext("DDIRECT") as unknown as DynamicContext);
  assert.ok(slackDm);
  assert.equal(slackDm.role, "user");
  assert.match(slackDm.content, /Shopify \("Flagship Store", team\)/);
  assert.match(slackDm.content, /Gmail \("Private Inbox", personal\)/);
  assert.match(slackDm.content, /Reports MCP \(MCP\)/);
  assert.doesNotMatch(slackDm.content, /no working sign-in/);

  // A server that lost its sign-in is listed apart, with the page where an admin fixes it.
  const [orders] = await db.insert(tables.mcpServer).values({
    organizationId: orgId, name: "Orders MCP", url: "https://mcp.example.test/orders", enabled: true, oauthCiphertext: "unreadable",
  }).returning({ id: tables.mcpServer.id });
  for (const channel of ["DDIRECT2", "CPUBLIC3"]) {
    const told = await connectedContextInstruction(makeContext(channel) as unknown as DynamicContext);
    assert.match(told!.content, new RegExp(`no working sign-in[^.]*Orders MCP: \\S*/connector/mcp/${orders!.id}\\?org=${orgId}`));
    assert.doesNotMatch(told!.content, /Orders MCP \(MCP\)/);
  }

  // Verified internal Slack channel sees team + MCP, never personal accounts.
  const slackInternal = await connectedContextInstruction(makeContext("CPUBLIC") as unknown as DynamicContext);
  assert.ok(slackInternal);
  assert.equal(slackInternal.role, "user");
  assert.match(slackInternal.content, /Shopify \("Flagship Store", team\)/);
  assert.match(slackInternal.content, /Reports MCP \(MCP\)/);
  assert.doesNotMatch(slackInternal.content, /Private Inbox|Gmail/);
  // The room is told that the list leaves out personal accounts, not that this speaker has one.
  assert.match(slackInternal.content, /leaves out the current speaker's own accounts/);
  assert.doesNotMatch(slackDm.content, /leaves out/);

  // External, guest, and unverified Slack channels leak nothing when external permissions are off.
  room.external = true;
  assert.equal(await connectedContextInstruction(makeContext("CEXTERNAL") as unknown as DynamicContext), null);

  // When external permissions are enabled, Slack Connect pre-injects only resources explicitly marked for external channels.
  const prevExternalFlag = process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
  t.after(() => {
    if (prevExternalFlag === undefined) delete process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
    else process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = prevExternalFlag;
  });
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  const externalCtx = makeContext("CEXTERNAL");
  const slackTeamId = externalCtx.channel.metadata.teamId;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: orgId, slackTeamId, slackChannelId: "CEXTERNAL", allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
  });
  // With nothing marked allowExternalChannels, nothing is injected.
  assert.equal(await connectedContextInstruction(makeContext("CEXTERNAL") as unknown as DynamicContext), null);

  // Mark one team account, one ready MCP, one waiting MCP and one custom API for external channels.
  await db.insert(tables.connection).values({
    organizationId: orgId,
    ownerMemberId: null,
    connectedByUserId: userId,
    provider: "notion",
    providerConfigId: "pc-notion-ext",
    connectedAccountId: "ca-notion-ext",
    accountLabel: "Partner Hub",
    remoteUserId: "remote-team-ext",
    remoteProjectId: "project-test",
    status: "active",
    allowExternalChannels: true,
  });
  await db.insert(tables.mcpServer).values([
    { organizationId: orgId, name: "Partner MCP", url: "https://mcp.example.test/partner", enabled: true, allowExternalChannels: true },
    { organizationId: orgId, name: "Waiting Partner MCP", url: "https://mcp.example.test/waiting", enabled: true, allowExternalChannels: true, oauthCiphertext: "unreadable" },
  ]);
  await db.insert(tables.customApi).values([
    { organizationId: orgId, createdByUserId: userId, name: "Internal Ledger", slug: "internal-ledger", baseUrl: "https://api.example.test/internal", authType: "bearer", authMeta: {}, credentialsSealed: "sealed", allowedMethods: ["GET"], allowExternalChannels: false },
    { organizationId: orgId, createdByUserId: userId, name: "Partner Stock", slug: "partner-stock", baseUrl: "https://api.example.test/partner", authType: "bearer", authMeta: {}, credentialsSealed: "sealed", allowedMethods: ["GET"], allowExternalChannels: true },
  ]);

  const externalMember = await connectedContextInstruction(makeContext("CEXTERNAL") as unknown as DynamicContext);
  assert.ok(externalMember);
  assert.equal(externalMember.role, "user");
  assert.match(externalMember.content, /Notion \("Partner Hub", team\)/);
  assert.match(externalMember.content, /Partner Stock \(REST API\)/);
  assert.match(externalMember.content, /Partner MCP \(MCP\)/);
  assert.match(externalMember.content, /Waiting Partner MCP/);
  assert.doesNotMatch(externalMember.content, /\/connector\/mcp\/|\?org=/, "external rooms never receive internal console links");
  assert.doesNotMatch(externalMember.content, /Flagship Store|Private Inbox|Gmail|Reports MCP|Orders MCP|Internal Ledger/);
  assert.doesNotMatch(externalMember.content, /leaves out|integration_connect|integration_manage/);

  // External participant gets the same external-allowed items, without admin MCP sign-in links.
  const externalSpeakerCtx = makeContext("CEXTERNAL");
  externalSpeakerCtx.session.auth.current = externalSpeakerCtx.session.auth.initiator = memberAuth(
    "waka-slack",
    { orgId, userId: null, memberId: null },
    { slackTeamId, slackUserId: "UPARTNER", slackThreadId: "CEXTERNAL:123.456", slackExternalSender: "true" },
  );
  const externalSpeaker = await connectedContextInstruction(externalSpeakerCtx as unknown as DynamicContext);
  assert.ok(externalSpeaker);
  assert.match(externalSpeaker.content, /Notion \("Partner Hub", team\)/);
  assert.match(externalSpeaker.content, /Partner Stock \(REST API\)/);
  assert.match(externalSpeaker.content, /Partner MCP \(MCP\)/);
  assert.doesNotMatch(externalSpeaker.content, /Waiting Partner MCP|no working sign-in|Flagship Store|Private Inbox|Reports MCP|Internal Ledger/);
  room.external = false;

  room.guest = true;
  assert.equal(await connectedContextInstruction(makeContext("CGUEST") as unknown as DynamicContext), null);
  room.guest = false;

  room.unavailable = true;
  assert.equal(await connectedContextInstruction(makeContext("CUNVERIFIED") as unknown as DynamicContext), null);
  room.unavailable = false;

  // When Team accounts in Slack channels is turned off, internal channel keeps team MCP only — never team connectors and never leaking personal accounts/emails into shared rooms.
  await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false }).where(eq(tables.slackConnection.organizationId, orgId));
  invalidateSlackConnections();
  const slackTeamOff = await connectedContextInstruction(makeContext("CPUBLIC2") as unknown as DynamicContext);
  assert.ok(slackTeamOff);
  assert.equal(slackTeamOff.role, "user");
  assert.doesNotMatch(slackTeamOff.content, /Flagship Store/);
  assert.doesNotMatch(slackTeamOff.content, /Private Inbox/);
  assert.match(slackTeamOff.content, /Reports MCP \(MCP\)/);
});
