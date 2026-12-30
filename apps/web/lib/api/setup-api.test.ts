import { createMcpServer, db, requireRow, tables, webThreadId, whereSql } from "@waka/db";
import { WEB_CHAT_INTRO } from "@waka/protocol/web-chat";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";

import { eq, inArray } from "drizzle-orm";
import { captureProductEvents } from "../analytics/capture-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { setSessionResolverForTests } from "../auth/session-user";
import type { MeContextBody } from "../contracts/me";
import { resolveMeContext } from "./me-context";
import { createReminderForOrg } from "./reminders-api";
import { soonOnceAt } from "./reminder-view-model";
import { disconnectConnectorAccount } from "../disconnect-connector";
import { readSetupProgress } from "./setup-api";
import { setupRequired, setupRequiredFrom } from "./setup-required";
import { teamsOpenToNewTeams } from "../teams-config";
import { teamsStatus } from "./teams-connection";
import { GET as readSetup } from "../../app/api/orgs/[orgId]/setup/route";

const orgId = randomUUID();
const alice = randomUUID();
const bob = randomUUID();
const outsider = randomUUID();

function as(userId: string) {
  setSessionResolverForTests(async () => userId);
}

function req(method: string, body?: unknown) {
  return new Request("http://localhost/api/orgs/x", {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

async function progress() {
  const res = await readSetup(req("GET"), { params: Promise.resolve({ orgId }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

before(async () => {
  for (const id of [alice, bob, outsider]) {
    await db.insert(tables.user).values({ id, name: id.slice(0, 8), email: `${id}@example.com` });
  }
  await db.insert(tables.organization).values({ id: orgId, name: "Setup Org", slug: `setup-${orgId.slice(0, 8)}`, timeZone: "Asia/Tokyo" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: alice, role: "admin" });
});

after(async () => {
  setSessionResolverForTests();
  await db.delete(tables.reminderOccurrence).where(whereSql("reminderOccurrence", { reminder: { organizationId: orgId } }));
  await db.delete(tables.reminder).where(eq(tables.reminder.organizationId, orgId));
  await db.delete(tables.message).where(eq(tables.message.organizationId, orgId));
  await db.delete(tables.chat).where(eq(tables.chat.organizationId, orgId));
  await db.delete(tables.mcpServer).where(eq(tables.mcpServer.organizationId, orgId));
  await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [alice, bob, outsider]));
  await db.$client.end();
});

describe("setup progress", () => {
  it("is for team members only", async () => {
    as(outsider);
    assert.equal((await progress()).status, 404);
  });

  it("remembers a member's web chat message when Setup is opened again", async (context) => {
    as(alice);
    const member = await db.query.member.findFirst({
      where: { organizationId: orgId, userId: alice }, columns: { id: true },
    }).then(requireRow);
    const listKey = "msg-history:" + webThreadId(member.id);
    context.after(() => db.delete(tables.chatStateLists).where(eq(tables.chatStateLists.listKey, listKey)));
    const append = (userId: string, isMe: boolean, text: string, expiresAt?: Date) =>
      db.insert(tables.chatStateLists).values({
        keyPrefix: "web", listKey, expiresAt,
        value: JSON.stringify({ id: randomUUID(), author: { userId, isMe }, text }),
      });

    assert.equal((await progress()).body.tried, false, "before the member writes");
    await append(member.id, false, WEB_CHAT_INTRO);
    await append("bot", true, "Welcome back");
    await append("another-member", false, "My own request");
    await append(member.id, false, "An expired message", new Date(0));
    assert.equal((await progress()).body.tried, false, "greeting, other authors and expired messages do not count");

    await append(member.id, false, "List this week's orders");
    assert.equal((await progress()).body.tried, true);
    assert.equal((await progress()).body.tried, true, "a fresh Setup request gets the same progress");
  });

  it("stores the setup task at its absolute minute across both occurrences of a repeated time", async (context) => {
    await db.update(tables.user).set({ timeZone: "America/New_York" }).where(eq(tables.user.id, alice));
    const events = captureProductEvents(context);
    try {
      for (const [from, zone] of [["2026-11-01T05:15Z", "America/New_York"], ["2026-11-01T06:15Z", "UTC"]] as const) {
        const now = new Date(from);
        const result = await createReminderForOrg({ organizationId: orgId, userId: alice }, {
          title: "Check the forecast", instruction: "Check tomorrow's forecast", platform: "web", entryPoint: "setup", setupTemplate: "edited",
          schedule: { kind: "once", at: soonOnceAt(now) },
        }, now);
        assert.ok(result.ok);
        const pair = [await events.next(), await events.next()];
        const created = pair.find(event => event.event === "waka_scheduled_task_created");
        assert.equal(created?.properties.entry_point, "setup");
        const started = pair.find(event => event.event === "waka_setup_try_started")!;
        assert.equal(started.event, "waka_setup_try_started");
        assert.equal(started.distinct_id, alice);
        assert.equal(started.properties.edited, true);
        assert.equal(started.properties.channel, "web");
        assert.equal(result.reminder.timeZone, zone);
        assert.equal(new Date(result.reminder.nextRunAt!).getTime(), now.getTime() + 120_000);
      }
    } finally {
      await db.update(tables.user).set({ timeZone: null }).where(eq(tables.user.id, alice));
    }
  });

  it("marks each step done from the team's and the member's own state", async () => {
    const saved = process.env;
    try {
      // Only Telegram is set up on this deployment.
      process.env = {
        ...saved,
        TELEGRAM_BOT_TOKEN: "123:test",
        SLACK_CLIENT_ID: "", SLACK_CLIENT_SECRET: "", SLACK_SIGNING_SECRET: "",
        WHATSAPP_ACCESS_TOKEN: "", WHATSAPP_PHONE_NUMBER_ID: "", WHATSAPP_APP_SECRET: "",
        LINQ_API_KEY: "", PHOTON_API_KEY: "",
      };
      as(alice);
      // Alice made the tasks of the test above, so she has tried Waka.
      assert.deepEqual((await progress()).body, { apps: ["telegram"], linked: [], tools: false, teammates: false, tried: true, rewards: null });

      const member = await db.query.member.findFirst({ where: { organizationId: orgId, userId: alice }, columns: { id: true } }).then(requireRow);
      // A code issued but not yet sent from Telegram does not count.
      await db.insert(tables.telegramBinding).values({ memberId: member.id, telegramUserId: null, boundAt: null, codeHash: "pending", codeExpiresAt: new Date(Date.now() + 600_000) });
      assert.deepEqual((await progress()).body.linked, []);
      await db.update(tables.telegramBinding).set({ telegramUserId: String(Date.now()), boundAt: new Date(), codeHash: null, codeExpiresAt: null }).where(eq(tables.telegramBinding.memberId, member.id));
      assert.deepEqual((await progress()).body.linked, ["telegram"]);


      const accountId = randomUUID();
      await db.insert(tables.connection).values({
        id: accountId, organizationId: orgId, provider: "calendar", accountLabel: "Work",
        connectedByUserId: alice, ownerMemberId: member.id, status: "expired",
        connectedAccountId: randomUUID(), remoteProjectId: randomUUID(), providerConfigId: randomUUID(), remoteUserId: randomUUID(),
      });
      assert.equal((await progress()).body.tools, false);
      await db.update(tables.connection).set({ status: "pending" }).where(eq(tables.connection.id, accountId));
      assert.equal((await progress()).body.tools, false);
      await db.update(tables.connection).set({ status: "active" }).where(eq(tables.connection.id, accountId));
      assert.equal((await progress()).body.tools, true);
      await db.delete(tables.connection).where(eq(tables.connection.id, accountId));

      await createMcpServer({ organizationId: orgId, createdByUserId: alice, name: "Pending",
        url: "https://mcp.example.test", headersCiphertext: null, oauthCiphertext: "unreadable" });
      assert.equal((await progress()).body.tools, false);
      const server = await createMcpServer({ organizationId: orgId, createdByUserId: alice, name: "Shop", url: "https://mcp.example.test", headersCiphertext: null });
      assert.ok(server.ok);
      assert.equal((await progress()).body.tools, true);

      await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: bob, role: "member" });
      assert.equal((await progress()).body.teammates, true);

      // Another member's progress is their own: Alice's Telegram and task are not Bob's.
      as(bob);
      assert.deepEqual((await progress()).body, { apps: ["telegram"], linked: [], tools: true, teammates: true, tried: false, rewards: null });
    } finally {
      process.env = saved;
    }
  });

  it("offers Microsoft Teams to a team in the pilot, whose first step it does with the credits", async () => {
    const saved = process.env;
    const team = randomUUID();
    await db.insert(tables.organization).values({ id: team, name: "Teams Org", slug: `teams-${team.slice(0, 8)}` });
    await db.insert(tables.member).values({ id: randomUUID(), organizationId: team, userId: alice, role: "admin" });
    const read = async () => {
      const response = await readSetup(req("GET"), { params: Promise.resolve({ orgId: team }) });
      const { apps, linked, rewards } = await response.json() as { apps: string[]; linked: string[]; rewards: { stage: string; unlockedAt: string | null }[] };
      return { apps, linked, rewards: rewards.map(({ stage, unlockedAt }) => [stage, unlockedAt !== null]) };
    };
    try {
      process.env = {
        ...saved, WAKA_BILLING: "1", BETTER_AUTH_URL: "https://waka.example.test",
        TEAMS_APP_ID: "local-app", TEAMS_APP_PASSWORD: "local-password", TEAMS_TENANT_ID: "", WAKA_FLAG_TEAMS_CHANNEL: orgId,
        TELEGRAM_BOT_TOKEN: "", SLACK_CLIENT_ID: "", SLACK_CLIENT_SECRET: "", SLACK_SIGNING_SECRET: "",
        WHATSAPP_ACCESS_TOKEN: "", WHATSAPP_PHONE_NUMBER_ID: "", WHATSAPP_APP_SECRET: "", LINQ_API_KEY: "", PHOTON_API_KEY: "",
      };
      as(alice);
      assert.deepEqual(await read(), { apps: [], linked: [], rewards: [["signup", true], ["team", false]] });
      process.env.WAKA_FLAG_TEAMS_CHANNEL = team;
      assert.deepEqual(await read(), { apps: ["teams"], linked: [], rewards: [["signup", true], ["slack", false], ["team", false]] });
      await db.insert(tables.teamsConnection).values({ organizationId: team, teamsTenantId: randomUUID(), createdById: alice });
      assert.deepEqual(await read(), { apps: ["teams"], linked: ["teams"], rewards: [["signup", true], ["slack", true], ["team", false]] });
    } finally {
      process.env = saved;
      await db.delete(tables.organization).where(eq(tables.organization.id, team));
    }
  });

  it("reports the Teams app installed only once Teams says so, apart from the linked step", async () => {
    const saved = process.env;
    const prefix = "openwaka:teams-notice:" + orgId;
    try {
      process.env = {
        ...saved, BETTER_AUTH_URL: "https://waka.example.test", TEAMS_STORE_APP_ID: "",
        TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: "test", TEAMS_TENANT_ID: "", WAKA_FLAG_TEAMS_CHANNEL: orgId,
      };
      const linked = async () => (await readSetupProgress({ organizationId: orgId, userId: alice, role: "admin" })).linked.includes("teams");
      assert.equal(await teamsOpenToNewTeams(), false, "a list of pilot teams cannot include a team that does not exist yet");
      process.env.WAKA_FLAG_TEAMS_CHANNEL = "1";
      assert.equal(await teamsOpenToNewTeams(), true);
      assert.equal(await linked(), false);

      const connectionId = randomUUID();
      const installed = async () => (await teamsStatus(orgId, false)).installed;
      await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: randomUUID() });
      await db.insert(tables.chatStateCache).values({ keyPrefix: prefix, cacheKey: "earlier", value: randomUUID() });
      assert.equal(await linked(), true, "linking the organization does the step");
      assert.equal(await installed(), false, "but is not an installation");
      await db.insert(tables.chatStateCache).values({ keyPrefix: prefix, cacheKey: "room", value: connectionId });
      assert.equal(await installed(), true);
      await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, prefix));
      await db.update(tables.teamsConnection).set({ botId: "28:bot" }).where(eq(tables.teamsConnection.id, connectionId));
      assert.equal(await installed(), true, "a first message is evidence too");

      const status = await teamsStatus(orgId, false);
      assert.equal(status.chatUrl, "https://teams.microsoft.com/l/chat/0/0?users=" + encodeURIComponent("28:" + process.env.TEAMS_APP_ID));
      assert.equal(status.storeUrl, null);
      const storeId = randomUUID();
      process.env.TEAMS_STORE_APP_ID = storeId;
      assert.equal((await teamsStatus(orgId, false)).storeUrl, "https://teams.microsoft.com/l/app/" + storeId);
      process.env.TEAMS_STORE_APP_ID = "https://elsewhere.example";
      assert.equal((await teamsStatus(orgId, false)).storeUrl, null);
      process.env.TEAMS_APP_PASSWORD = "";
      assert.equal(await teamsOpenToNewTeams(), false);
    } finally {
      process.env = saved;
      await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, prefix));
      await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.organizationId, orgId));
    }
  });

  it("adds the starter credits a step has just unlocked, and leaves out a stage nobody can unlock here", async (context) => {
    const saved = process.env;
    const team = randomUUID();
    await db.insert(tables.organization).values({ id: team, name: "Rewards Org", slug: `rewards-${team.slice(0, 8)}` });
    await db.insert(tables.member).values({ id: randomUUID(), organizationId: team, userId: alice, role: "admin" });
    const rewards = async () => {
      const response = await readSetup(req("GET"), { params: Promise.resolve({ orgId: team }) });
      return ((await response.json()) as { rewards: { stage: string; credits: number; unlockedAt: string | null }[] }).rewards
        .map(({ stage, credits, unlockedAt }) => [stage, credits, unlockedAt !== null]);
    };
    const events = captureProductEvents(context);
    try {
      process.env = {
        ...saved, WAKA_BILLING: "1", TELEGRAM_BOT_TOKEN: "",
        SLACK_CLIENT_ID: "local-client", SLACK_CLIENT_SECRET: "local-secret", SLACK_SIGNING_SECRET: "local-signing",
        WHATSAPP_ACCESS_TOKEN: "", WHATSAPP_PHONE_NUMBER_ID: "", WHATSAPP_APP_SECRET: "", LINQ_API_KEY: "", PHOTON_API_KEY: "",
      };
      as(alice);
      assert.deepEqual(await rewards(), [["signup", 1_000, true], ["slack", 4_000, false], ["team", 4_000, false]]);
      assert.deepEqual((await events.next()).properties.stage, "signup");
      await db.insert(tables.slackConnection).values({
        organizationId: team, slackTeamId: `T${team}`, slackTeamName: "Acme", botUserId: "U1", appId: "A1", botTokenSealed: "sealed",
      });
      assert.deepEqual(await rewards(), [["signup", 1_000, true], ["slack", 4_000, true], ["team", 4_000, false]]);
      assert.deepEqual((await events.next()).properties.stage, "slack");
      assert.deepEqual(await rewards(), [["signup", 1_000, true], ["slack", 4_000, true], ["team", 4_000, false]]);
    } finally {
      process.env = saved;
      await db.delete(tables.organization).where(eq(tables.organization.id, team));
    }
  });
});

describe("setup's required steps", () => {
  const saved = process.env;
  const organizations: string[] = [];
  const users: string[] = [];

  beforeEach(() => {
    process.env = {
      ...saved, SLACK_CLIENT_ID: "local-client", SLACK_CLIENT_SECRET: "local-secret", SLACK_SIGNING_SECRET: "local-signing",
      WAKA_SETUP_REQUIRED_FROM: "2026-12-01",
    };
  });

  after(async () => {
    process.env = saved;
    await dropTestOrgs(organizations);
    await dropTestUsers(users);
  });

  async function team(createdAt = new Date("2026-12-22T00:00:00Z")) {
    const organizationId = await makeTestOrg();
    const userId = await makeTestUser();
    organizations.push(organizationId);
    users.push(userId);
    await makeTestMember(organizationId, userId);
    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.organizationId, organizationId));
    await db.update(tables.organization).set({ createdAt }).where(eq(tables.organization.id, organizationId));
    return { organizationId, userId, role: "admin" };
  }

  function connectSlack({ organizationId, userId }: { organizationId: string; userId: string }) {
    return db.insert(tables.slackConnection).values({
      organizationId, slackTeamId: `T${randomUUID()}`, slackTeamName: "Acme", botUserId: "U1", appId: "A1", botTokenSealed: "sealed", createdById: userId,
    });
  }

  const teamsApp = { BETTER_AUTH_URL: "https://waka.example.test", TEAMS_APP_ID: "local-app", TEAMS_APP_PASSWORD: "local-password", TEAMS_TENANT_ID: "" };

  function connectTeams({ organizationId, userId }: { organizationId: string; userId: string }) {
    return db.insert(tables.teamsConnection).values({ organizationId, teamsTenantId: randomUUID(), createdById: userId });
  }

  function connectTool({ organizationId, userId }: { organizationId: string; userId: string }) {
    return createMcpServer({ organizationId, createdByUserId: userId, name: "Shop", url: "https://mcp.example.test", headersCiphertext: null });
  }

  it("opens only the approved team's chat without required setup", async t => {
    const approved = await team();
    const ordinary = await team();
    assert.equal(await setupRequired(approved), true);
    const [application] = await db.insert(tables.earlyAccessApplication).values({
      email: `${randomUUID()}@example.test`, company: "Example", role: "operations", companySize: "11-50", companyKind: "agency",
      chatApps: [], tools: [], firstTask: "Prepare a report", locale: "en", sourcePage: "direct", status: "approved",
      reviewedAt: new Date(), claimedAt: new Date(), claimedUserId: approved.userId, organizationId: approved.organizationId,
    }).returning();
    t.after(async () => { await db.delete(tables.earlyAccessApplication).where(eq(tables.earlyAccessApplication.id, application.id)); });
    assert.equal(await setupRequired(approved), false);
    assert.equal(await setupRequired(ordinary), true);
  });

  it("hold a new team's admin until Slack and a tool are both connected, in either order", async () => {
    const slackFirst = await team();
    assert.equal(await setupRequired(slackFirst), true);
    await connectSlack(slackFirst);
    assert.equal(await setupRequired(slackFirst), true);
    await connectTool(slackFirst);
    assert.equal(await setupRequired(slackFirst), false);

    const toolFirst = await team();
    await connectTool(toolFirst);
    assert.equal(await setupRequired(toolFirst), true);
    await connectSlack(toolFirst);
    assert.equal(await setupRequired(toolFirst), false);
  });

  it("counts a custom API after credential entry and keeps the console open if it is disabled", async () => {
    const actor = await team();
    await connectSlack(actor);
    const { organizationId } = actor;
    await db.insert(tables.customApi).values({
      organizationId, name: "Orders", slug: "orders", baseUrl: "https://orders.example.test",
      allowedMethods: ["GET"], authType: "bearer", authMeta: {},
    });
    const state = async () => ({ required: await setupRequired(actor), done: (await readSetupProgress(actor)).tools });
    assert.deepEqual(await state(), { required: true, done: false });
    const filter = eq(tables.customApi.organizationId, organizationId);
    await db.update(tables.customApi).set({ credentialsSealed: "sealed" }).where(filter);
    assert.deepEqual(await state(), { required: false, done: true });
    await db.update(tables.customApi).set({ enabled: false }).where(filter);
    assert.deepEqual(await state(), { required: false, done: false });
  });

  it("take Microsoft Teams in place of Slack, and hold a team that is offered only Teams", async () => {
    const actor = await team();
    Object.assign(process.env, teamsApp, { SLACK_CLIENT_ID: "" });
    process.env.WAKA_FLAG_TEAMS_CHANNEL = "another-team";
    assert.equal(await setupRequired(actor), false, "no team chat app is offered");
    process.env.WAKA_FLAG_TEAMS_CHANNEL = actor.organizationId;
    assert.equal(await setupRequired(actor), true);
    await connectTool(actor);
    assert.equal(await setupRequired(actor), true);
    await connectTeams(actor);
    assert.equal(await setupRequired(actor), false);
    // Turning the pilot off again on a deployment with Slack does not hold the team.
    Object.assign(process.env, { SLACK_CLIENT_ID: "local-client", WAKA_FLAG_TEAMS_CHANNEL: "0" });
    assert.equal(await setupRequired(actor), false);
  });

  it("stay done when the tool expires or belongs to another member, but not for an unfinished sign-in", async () => {
    const connected = { status: "active", connectedAccountId: "account", providerConfigId: "config", remoteProjectId: "project" };
    async function withAccount(values: { accountLabel?: string; status?: string }, colleagues?: "private" | "shared") {
      const actor = await team();
      await connectSlack(actor);
      const colleague = await makeTestUser();
      users.push(colleague);
      await makeTestMember(actor.organizationId, colleague);
      const userId = colleagues ? colleague : actor.userId;
      const memberId = async (user: string) => requireRow(await db.query.member.findFirst({
        where: { organizationId: actor.organizationId, userId: user }, columns: { id: true },
      })).id;
      const connectionId = randomUUID();
      await db.insert(tables.connection).values({
        id: connectionId, organizationId: actor.organizationId, provider: "gmail", connectedByUserId: userId, ownerMemberId: await memberId(userId),
        remoteUserId: randomUUID(), ...values,
      });
      if (colleagues === "shared") {
        await db.insert(tables.connectionMemberAccess).values({ connectionId, organizationId: actor.organizationId, memberId: await memberId(actor.userId) });
      }
      return { required: await setupRequired(actor), done: (await readSetupProgress(actor)).tools };
    }
    assert.deepEqual(await withAccount({ status: "pending" }), { required: true, done: false });
    assert.deepEqual(await withAccount({ ...connected, accountLabel: "Work" }), { required: false, done: true });
    assert.deepEqual(await withAccount({ ...connected, accountLabel: "Work", status: "expired" }), { required: false, done: false });
    assert.deepEqual(await withAccount({ ...connected, accountLabel: "Work" }, "private"), { required: false, done: false });
    assert.deepEqual(await withAccount({ ...connected, accountLabel: "Work" }, "shared"), { required: false, done: true });
  });

  it("do not hold members, earlier teams, a deployment without Slack or one that has not turned this on", async () => {
    const actor = await team();
    assert.equal(await setupRequired({ ...actor, role: "member" }), false);
    assert.equal(await setupRequired(await team(new Date("2026-11-30T23:59:59Z"))), false);
    process.env.SLACK_CLIENT_ID = "";
    assert.equal(await setupRequired(actor), false);
    process.env.SLACK_CLIENT_ID = "local-client";
    delete process.env.WAKA_SETUP_REQUIRED_FROM;
    assert.equal(await setupRequired(actor), false);
  });

  it("let an admin who has used web chat keep the console after disconnecting", async () => {
    const actor = await team();
    const addMessage = async (platform: string) => {
      const chatId = randomUUID();
      await db.insert(tables.chat).values({ id: chatId, organizationId: actor.organizationId, platform, channelId: randomUUID(), chatType: "p2p" });
      const id = randomUUID();
      await db.insert(tables.message).values({
        id, turnId: id, chatId, organizationId: actor.organizationId, createdByUserId: actor.userId, role: "user", parts: [{ type: "text", text: "Hi" }],
      });
    };
    // Chatting in an app linked during setup does not end setup.
    await addMessage("telegram");
    assert.equal(await setupRequired(actor), true);
    await addMessage("web");
    assert.equal(await setupRequired(actor), false);
  });

  it("keeps teams that only connected a legacy third-party chat connector past setup even after disconnecting with no web messages", async () => {
    const actor = await team();
    await connectSlack(actor);
    // A brand-new team with only Slack cannot skip step 2.
    assert.equal(await setupRequired(actor), true);
    const connectionId = randomUUID();
    await db.insert(tables.connection).values({
      id: connectionId, organizationId: actor.organizationId, provider: "slack", accountLabel: "Legacy Slack",
      status: "active", connectedByUserId: actor.userId, remoteUserId: randomUUID(),
      connectedAccountId: "acct-legacy", providerConfigId: "cfg-legacy", remoteProjectId: "proj-legacy",
    });
    // Completing setup records completion without relying on keeping the revoked connection row.
    assert.equal(await setupRequired(actor), false);
    assert.equal((await readSetupProgress(actor)).tools, true);
    await db.delete(tables.connection).where(eq(tables.connection.id, connectionId));
    // Even with zero web chat messages and zero remaining tools, the admin is never sent back to step 2.
    assert.equal(await setupRequired(actor), false);
    // Disconnecting directly (e.g. from chat) before setupRequired was ever called also records completion atomically.
    const chatOnly = await team();
    await connectSlack(chatOnly);
    const chatConnId = randomUUID();
    await db.insert(tables.connection).values({
      id: chatConnId, organizationId: chatOnly.organizationId, provider: "slack", accountLabel: "Legacy Slack",
      status: "active", connectedByUserId: chatOnly.userId, remoteUserId: randomUUID(),
      connectedAccountId: "acct-chat-only", providerConfigId: "cfg-chat-only", remoteProjectId: "proj-chat-only",
    });
    const disconnected = await disconnectConnectorAccount(chatOnly, "slack", chatConnId, { async disconnect() {} });
    assert.deepEqual(disconnected, { ok: true });
    assert.equal(await setupRequired(chatOnly), false);
    // And a fresh team that never connected a tool is still held at step 2.
    const fresh = await team();
    await connectSlack(fresh);
    assert.equal(await setupRequired(fresh), true);
  });

  it("reach the console with the member's teams", async () => {
    const actor = await team();
    setSessionResolverForTests(async () => actor.userId);
    const required = async () => (await resolveMeContext(new Request("http://localhost/api/me/context"))).body;
    assert.equal((await required() as MeContextBody).setupRequired, true);
    await connectSlack(actor);
    await connectTool(actor);
    assert.equal("setupRequired" in await required(), false);
  });

  it("read the date from the environment and ignore one that is not a date", (context) => {
    const warn = context.mock.method(console, "warn", () => {});
    assert.equal(setupRequiredFrom({ NODE_ENV: "test" }), null);
    assert.equal(setupRequiredFrom({ NODE_ENV: "test", WAKA_SETUP_REQUIRED_FROM: " " }), null);
    assert.equal(setupRequiredFrom({ NODE_ENV: "test", WAKA_SETUP_REQUIRED_FROM: "2026-12-24T08:00:00Z" })?.toISOString(), "2026-12-24T08:00:00.000Z");
    assert.equal(warn.mock.callCount(), 0);
    assert.equal(setupRequiredFrom({ NODE_ENV: "test", WAKA_SETUP_REQUIRED_FROM: "yes" }), null);
    assert.equal(warn.mock.callCount(), 1);
  });
});
