import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { createEventTrigger, db, webConversationThreadId, QUIET_TASK_PREFIX, requireRow, sealChannelSecret, settleWaitingApproval, startGoal, tables, whereSql } from "@waka/db";
import { dropTestUsers, makeTestMember } from "@waka/db/testing";

import { and, eq, inArray, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, test, type TestContext } from "node:test";

import type { RouteHandlerArgs } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import { slackContinuationToken, type SlackChannelState } from "eve/channels/slack";

import { DEFAULT_SLACK_CHANNEL_POLICY, normalizeSlackChannelPolicy } from "../../lib/slack-channel-policy";
import { setEventSink } from "../../lib/event-log";
import { invalidateSlackConnections, resolveSlackBotToken } from "../../lib/slack-connection";
import { clearStoppedRequests, readStoppedRequest, saveStoppedRequest, stoppedRequestKey } from "../../lib/stopped-requests";
import slack, { postScheduledSlackResult } from "../channels/slack";
import { planFirstUpdate } from "./first-update";
import { turnModel, type TurnModel } from "./model-selection";
import { QUIET_ACTIONS } from "./quiet-question";
import { slackModelFooter } from "./slack-follow";
import {
  announceSlackStop,
  currentSlackReply,
  trackSlackReply,
  finishSlackAgentSessionTurn,
  formatAgentSessionTitle,
  parseAgentSessionStoppedEvent,
  resumeSlackAgentSession,
  setSlackAgentSessionStatus,
  startSlackAgentSessionTurn,
  suspendSlackAgentSession,
  type SlackAgentSessionState,
} from "./slack-agent-session";
import { slackBudgetSelection } from "./batch-channel-controls";
import { saveWaitingApproval } from "../../lib/waiting-approvals";
import { SLACK_EVENT_ACCESS_CACHE_PREFIX } from "./slack-event-access";
import { goalWakeIssuerPrefix } from "./goal-auth";
import { adminNames } from "./runtime-capabilities";
import { checkSlackScheduledMember, requireSlackDeliveryTarget, slackSessionAddress } from "./slack-auth";
import { readCurrentSlackChannelHistory } from "./slack-channel-history";
import { createSlackMemberResolver, createSlackSenderResolver, placeholderEmail } from "./slack-member";
import {
  followsSlackThread,
  isSlackHelp,
  parseSlackAppHomeMessagesOpen,
  parseSlackChannelJoinMessage,
  reactToSlackMessage,
  SLACK_CHANNEL_JOIN_REACTION,
  slackHelp,
  slackTextControl,
  SLACK_DM_WELCOME,
  SLACK_FOLLOW_MS,
  SLACK_GREETING,
  SLACK_REFUSAL,
} from "./slack-follow";
import { DICTIONARY } from "../../lib/i18n";
import { isSlackRefusal, SLACK_EXTERNAL_NOTICE, slackGuestRefusal } from "./slack-refusal";
import {
  SLACK_ACCESS_PREFIX,
  claimExternalSlackFollow,
  claimPublicSlackRefusal,
  claimSlackHomeWelcome,
  clearSlackSessionInteractions,
  clearSlackThreadCache,
  clearSlackThreadInteraction,
  hasInternalSlackMention,
  hasSlackThreadInteraction,
  hydrateSlackThreadCache,
  muteSlackThread,
  pruneExpiredSlackThreadCache,
  readSlackThreadCache,
  readWakaSlackPost,
  recordInternalSlackMention,
  recordSlackInboundEvent,
  recordSlackOutboundMessage,
  recordSlackThreadInteraction,
  recordWakaSlackEcho,
  recordWakaSlackPost,
  releaseExternalSlackFollow,
  restartSlackSaving,
  savedSlackChannelForADay,
} from "./slack-thread-cache";
import { sessions } from "eve/server";
import { turnMark } from "./turn-limits";
import { closeScheduledBudget } from "./scheduled-budget";
import { shownPartLine } from "@waka/protocol/shown-part";
import { askedStep } from "./scheduled-step-fixture";
import { recordScheduledOutcome } from "./scheduled-result";
import { dispatchDueReminders } from "./scheduled-run";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackButtonIds } from "./slack-button-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { type MemberAuth } from "./tool-support";
import { fetchSlack, slackWebhookContext, verifySlackWebhook } from "./slack-webhook";
import { STEP_ANSWERS } from "./step-answers";

const orgId = randomUUID();
const otherOrg = randomUUID();
const userId = randomUUID();
const email = `${userId}@example.test`;
const teamId = "T" + randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
const appId = "ALOCAL";
const botToken = "xoxb-local";
const secret = "abcdef123456";

async function connect(organizationId = orgId, slackTeamId = teamId, slackAppId = appId, token = botToken) {
  const connection = await db.insert(tables.slackConnection).values({
      organizationId, slackTeamId, slackTeamName: "Local", appId: slackAppId, botUserId: "UBOT",
      botTokenSealed: sealChannelSecret(token),
    }).returning().then(([row]) => requireRow(row));
  invalidateSlackConnections();
  return connection;
}

before(async () => {
  process.env.SLACK_SIGNING_SECRET = ` ${secret} `;
  process.env.CHANNEL_SECRET_KEY = "slack-tests-local-encryption-key";
  await db.insert(tables.user).values({ id: userId, email, name: "Slack User", emailVerified: true });
  await db.insert(tables.organization).values([orgId, otherOrg].map((id) => ({ id, name: id, slug: id })));
});

after(async () => {
  await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, otherOrg]));
  await db.delete(tables.user).where(whereSql("user", { OR: [{ id: userId }, { email: { like: `slack-${teamId.toLowerCase()}-` + "%" } }] }));
  await db.$client.end();
});

test("Slack matches a verified email only inside the connection's team and rechecks membership on a cache hit", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const other = await db
    .insert(tables.member)
    .values({ id: randomUUID(), organizationId: otherOrg, userId, role: "member", createdAt: new Date(1) })
    .returning()
    .then(([row]) => requireRow(row));
  const own = await db
    .insert(tables.member)
    .values({ id: randomUUID(), organizationId: orgId, userId, role: "admin", createdAt: new Date(2) })
    .returning()
    .then(([row]) => requireRow(row));

  let now = 0;
  let address = email.toUpperCase();
  const request = t.mock.fn(async (input: Parameters<typeof import("eve/channels/slack").callSlackApi>[0]) => {
    assert.deepEqual(input, { botToken, operation: "users.info", body: { user: "USLACK" } });
    return { ok: true, user: { id: "USLACK", team_id: teamId, profile: { email: address } } };
  });
  const resolve = createSlackMemberResolver(request, () => now);
  assert.deepEqual(await resolve("USLACK", teamId), { orgId, userId, memberId: own.id });

  await db.delete(tables.member).where(eq(tables.member.id, own.id)).returning().then(([row]) => requireRow(row));
  const autoMember = await resolve("USLACK", teamId);
  assert.ok(autoMember);
  assert.notEqual(autoMember.userId, userId);
  assert.deepEqual(await db.query.member.findMany({ where: { userId } }), [other]);
  await db.insert(tables.member).values(own);
  assert.deepEqual(await resolve("USLACK", teamId), { orgId, userId, memberId: own.id });
  await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
  assert.deepEqual(await resolve("USLACK", teamId), autoMember);
  assert.equal(request.mock.callCount(), 1);

  address = "no-account@example.test";
  now = 5 * 60_000;
  assert.deepEqual(await resolve("USLACK", teamId), autoMember);
  assert.equal(request.mock.callCount(), 2);
  assert.equal(await resolve("USLACK", "TEXTERNAL"), null);
});

test("Slack creates a regular member for an unknown email and reuses the cached profile", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const sender = "UNEW";
  const request = t.mock.fn(async () => ({
    ok: true, user: { id: sender, team_id: teamId, profile: { email: "unknown@example.test", real_name: " New Slack Member " } },
  }));
  const resolve = createSlackMemberResolver(request);
  assert.equal(await resolve(sender, teamId, false), null);
  const member = await resolve(sender, teamId);
  assert.ok(member);
  assert.equal(member.orgId, orgId);
  assert.deepEqual(await resolve(sender, teamId), member);
  assert.equal(request.mock.callCount(), 1);
  const stored = await db.query.member.findFirst({ where: { id: member.memberId }, with: { user: true } }).then(requireRow);
  const digest = createHash("sha256").update(`${teamId}:${sender}`).digest("hex").slice(0, 24);
  assert.equal(stored.role, "member");
  assert.equal(stored.user.email, `slack-${teamId.toLowerCase()}-${digest}@slack.invalid`);
  assert.equal(stored.user.emailVerified, false);
  assert.equal(stored.user.name, "New Slack Member");
  assert.equal(await checkSlackScheduledMember(orgId, member.userId, member.memberId), teamId);
  await db
    .update(tables.slackConnection)
    .set({ slackTeamId: "TDIFFERENT" })
    .where(eq(tables.slackConnection.id, connection.id))
    .returning()
    .then(([row]) => requireRow(row));
  await assert.rejects(checkSlackScheduledMember(orgId, member.userId, member.memberId), /slack_member_unavailable/);
});

test("Slack creates one user and membership for concurrent first messages", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const events = captureProductEvents(t);
  const sender = "UCONCURRENT";
  const resolve = createSlackMemberResolver(async () => ({
    ok: true, user: { id: sender, team_id: teamId },
  }));
  const results = await Promise.all(Array.from({ length: 8 }, () => resolve(sender, teamId)));
  const [member] = results;
  assert.ok(member);
  assert.deepEqual(results, Array(8).fill(member));
  const joined = await events.next();
  assert.deepEqual([joined.event, joined.distinct_id], ["waka_channel_member_joined", member.userId]);
  assert.deepEqual(ownProperties(joined), { product: "waka", source: "slack", org_id: orgId, channel: "slack", account_kind: "placeholder" });
  await events.none();
  const stored = await db.query.user.findFirst({ where: { id: member.userId }, with: { members: true } }).then(requireRow);
  assert.equal(stored.name, "Slack user");
  assert.equal(stored.members.length, 1);
});

test("Slack uses the display name when the profile has no email or real name", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const member = await createSlackMemberResolver(async () => ({
    ok: true, user: { id: "UNOEMAIL", team_id: teamId, profile: { display_name: "Slack Display Name" } },
  }))("UNOEMAIL", teamId);
  assert.ok(member);
  const user = await db.query.user.findFirst({ where: { id: member.userId } }).then(requireRow);
  assert.equal(user.name, "Slack Display Name");
  assert.match(user.email, /@slack\.invalid$/);
});

test("Slack rejects bots, deleted users, strangers and senders in a different workspace", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const before = await db.$count(tables.member, eq(tables.member.organizationId, orgId));
  for (const [sender, flags] of Object.entries({
    UBOT: { is_bot: true },
    UDELETED: { deleted: true },
    USTRANGER: { is_stranger: true },
    UEXTERNAL: { team_id: "TEXTERNAL" },
  })) {
    const request = t.mock.fn(async () => ({
      ok: true, user: { id: sender, team_id: teamId, profile: { email }, ...flags },
    }));
    const resolve = createSlackMemberResolver(request);
    assert.equal(await resolve(sender, teamId), null);
    assert.equal(await resolve(sender, teamId), null);
    assert.equal(request.mock.callCount(), 1);
  }
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, orgId)), before);
});

test("Slack refuses single- and multi-channel guests without creating or reusing a member", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const count = () => db.$count(tables.member, eq(tables.member.organizationId, orgId));
  const before = await count();
  for (const [sender, flags] of Object.entries({
    USINGLE: { is_restricted: true, is_ultra_restricted: true },
    UMULTI: { is_restricted: true, is_ultra_restricted: false },
  })) {
    const request = t.mock.fn(async () => ({
      ok: true, user: { id: sender, team_id: teamId, profile: { email: `${sender}@example.test` }, ...flags },
    }));
    const resolveSender = createSlackSenderResolver(request);
    assert.deepEqual(await resolveSender(sender, teamId), { guest: true });
    assert.equal(await createSlackMemberResolver(request)(sender, teamId), null);
    assert.equal(await resolveSender(sender, teamId, true, true), null);
  }
  assert.equal(await count(), before);

  // A member created for someone before they became a guest (or before this rule) is no longer used.
  let now = 0;
  let restricted = false;
  const request = async () => ({ ok: true, user: { id: "UDEMOTED", team_id: teamId, is_restricted: restricted, profile: { email: "demoted@example.test" } } });
  const resolve = createSlackMemberResolver(request, () => now);
  const earlier = await resolve("UDEMOTED", teamId);
  assert.ok(earlier);
  restricted = true;
  assert.deepEqual(await resolve("UDEMOTED", teamId), earlier, "the cached profile is used for five minutes");
  now = 5 * 60_000;
  assert.equal(await resolve("UDEMOTED", teamId), null);
  assert.equal(await count(), before + 1);
});

test("Slack lets a guest whose verified email matches a team account act as that account", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  // The first test leaves the account on the team, unverified.
  const own = await db.query.member.findFirst({ where: { organizationId: orgId, userId } }).then(requireRow);
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, userId));
  t.after(async () => { await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, userId)); });
  const resolve = createSlackSenderResolver(async () => ({
    ok: true, user: { id: "UGUESTACCOUNT", team_id: teamId, is_restricted: true, profile: { email } },
  }));
  assert.deepEqual(await resolve("UGUESTACCOUNT", teamId), { member: { orgId, userId, memberId: own.id } });
});

test("Slack refuses mentions privately until the team is targeted, then publicly once without following", async (t) => {
  t.mock.property(process, "env", { ...process.env, FLAGS: "", WAKA_FLAG_SLACK_EXTERNAL_UX: otherOrg });
  const connection = await connect();
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row));
    await db.update(tables.organization).set({ replyLanguage: null }).where(eq(tables.organization.id, orgId));
  });
  await db.update(tables.organization).set({ replyLanguage: "pt-BR" }).where(eq(tables.organization.id, orgId));
  const before = await db.$count(tables.member, eq(tables.member.organizationId, orgId)) + 1;
  const sent: [string, Record<string, string>][] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).replace("https://slack.com/api/", "");
    const raw = String(init?.body ?? "");
    const fields = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (operation === "users.info") {
      if (fields.user === "UOUTSIDE") return Response.json({ ok: true, user: { id: fields.user, team_id: "TOUTSIDE" } });
      return Response.json({ ok: true, user: { id: fields.user, team_id: teamId, is_restricted: true, is_ultra_restricted: fields.user === "USINGLEDM", profile: {} } });
    }
    sent.push([operation, fields]);
    return Response.json({ ok: true, channel: fields.channel, ts: slackTs(Date.now(), sent.length), message_ts: slackTs(Date.now(), sent.length) });
  });
  const pending: Promise<unknown>[] = [];
  // Eve binds the session operations up front; a refused sender must never use them.
  const guestArgs = {
    ...args,
    from: () => ({ send: never, respond: never, cancel: never }),
    waitUntil: (promise: Promise<unknown>) => { pending.push(promise); },
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  const deliver = async (event: object) => {
    const authorizations = [{ team_id: teamId, user_id: "UBOT", is_bot: true }];
    assert.equal((await slackPostRoute.handler(slackRequest(eventBody(event, { event_id: randomUUID(), authorizations }), { signedWith: secret }), guestArgs)).status, 200);
    await Promise.all(pending.splice(0));
  };
  const root = slackTs(Date.now() - 2_000);
  const mention = { type: "app_mention", team: teamId, channel: "CGUEST", text: "<@UBOT> hello" };
  const [admin] = await db.insert(tables.user).values({ id: randomUUID(), email: randomUUID() + "@example.test", name: "Ada Admin", emailVerified: true }).returning();
  t.after(async () => { await db.delete(tables.user).where(eq(tables.user.id, admin.id)); });
  await db.insert(tables.member).values({ organizationId: orgId, id: randomUUID(), userId: admin.id, role: "admin", createdAt: new Date(0) });
  // Only a message the guest alone reads names the admins.
  const guest = slackGuestRefusal("pt-BR", await adminNames(orgId));
  assert.match(guest, /convidar com o e-mail.*Seus admins: Ada Admin/);
  await deliver({ ...mention, user: "UOUTSIDE", ts: root });
  await deliver({ ...mention, user: "UMULTIDM", ts: slackTs(Date.now() - 1_000), thread_ts: root });
  const legacy = sent.filter(([operation]) => operation === "chat.postMessage" || operation === "chat.postEphemeral");
  assert.deepEqual(legacy.map(([operation, fields]) => [operation, fields.channel, fields.text, fields.user]), [
    ["chat.postEphemeral", "CGUEST", "A Setall não pode responder a esta conta do Slack.", "UOUTSIDE"],
    ["chat.postEphemeral", "CGUEST", guest, "UMULTIDM"],
  ]);
  assert.deepEqual(legacy.map(([, fields]) => fields.thread_ts), [undefined, root], "Slack hides a private notice in a thread without replies");
  sent.length = 0;

  // The private refusals above must not consume the first public notice for this thread.
  process.env.WAKA_FLAG_SLACK_EXTERNAL_UX = orgId;
  await deliver({ type: "message", channel_type: "im", team: teamId, user: "USINGLEDM", channel: "DGUEST", ts: slackTs(Date.now(), 1), text: "hello" });
  await deliver({ ...mention, user: "UOUTSIDE", ts: slackTs(Date.now(), 8), thread_ts: root });
  await deliver({ ...mention, user: "UOUTSIDE", ts: slackTs(Date.now(), 9), thread_ts: root });
  await deliver({ ...mention, user: "UMULTIDM", ts: slackTs(Date.now(), 10), thread_ts: root });
  const next = slackTs(Date.now(), 11);
  await deliver({ ...mention, user: "UMULTIDM", ts: next });
  const text = SLACK_REFUSAL.guest["pt-BR"];
  const external = SLACK_REFUSAL.unknown["pt-BR"];
  const replies = sent.filter(([operation]) => operation === "chat.postMessage" || operation === "chat.postEphemeral");
  assert.deepEqual(replies.map(([operation, fields]) => [operation, fields.channel, fields.text, fields.user]), [
    ["chat.postMessage", "DGUEST", guest, undefined],
    ["chat.postMessage", "CGUEST", external, undefined],
    ["chat.postEphemeral", "CGUEST", external, "UOUTSIDE"],
    ["chat.postEphemeral", "CGUEST", guest, "UMULTIDM"],
    ["chat.postMessage", "CGUEST", text, undefined],
  ]);
  assert.deepEqual(replies.slice(1, 4).map(([, fields]) => fields.thread_ts), [root, root, root]);
  assert.equal(await followsSlackThread(connection, "CGUEST", root), false);
  assert.equal(await followsSlackThread(connection, "CGUEST", next), false);
  await deliver({ type: "message", channel: "CGUEST", user: "UBOT", app_id: appId, ts: slackTs(Date.now(), 12), thread_ts: root, text: external });
  assert.equal(await followsSlackThread(connection, "CGUEST", root), false);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, orgId)), before);
});

test("Slack refusal cooldown is atomic, lasts ten minutes and is scoped to the organization, channel and thread", async () => {
  const claim = () => claimPublicSlackRefusal(orgId, "CCOOLDOWN", "123.456");
  assert.equal(await claim(), true);
  const where = { keyPrefix: "openwaka:slack-ext-refusal:" + orgId, cacheKey: "CCOOLDOWN:123.456" };
  const row = await db.query.chatStateCache.findFirst({ where });
  assert.equal(row!.expiresAt!.getTime() - row!.updatedAt.getTime(), 10 * 60_000);
  assert.equal(await claim(), false);
  assert.deepEqual(await db.query.chatStateCache.findFirst({ where }), row);
  assert.equal(await claimPublicSlackRefusal(orgId, "CCOOLDOWN", "123.457"), true);
  assert.equal(await claimPublicSlackRefusal(orgId, "COTHER", "123.456"), true);
  assert.equal(await claimPublicSlackRefusal(otherOrg, "CCOOLDOWN", "123.456"), true);
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now()
    WHERE key_prefix = ${where.keyPrefix} AND cache_key = ${where.cacheKey}`);
  assert.equal((await Promise.all([claim(), claim(), claim()])).filter(Boolean).length, 1);
  assert.equal(await claim(), false);
});

test("Slack greetings, guest refusals and external access directions agree in every language", () => {
  const guestEmail = {
    en: /team admin invites them with the email address they use in Slack/i,
    zh: /团队管理员用你在 Slack 的邮箱邀请/,
    "pt-BR": /admin da equipe os convidar com o e-mail que usam no Slack/i,
    de: /Team-Admin sie mit ihrer E-Mail-Adresse aus Slack einlädt/i,
  };
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    const greeting = SLACK_GREETING[locale];
    assert.ok(isSlackRefusal(SLACK_EXTERNAL_NOTICE.enabled[locale].replace("<@USER>", "@Waka")));
    assert.ok(isSlackRefusal(SLACK_EXTERNAL_NOTICE.askAgain[locale].replace("USER", "UOLD|Waka")));
    const bullets = greeting.split("\n").filter((line) => line.startsWith("• "));
    assert.equal(bullets.length, 6, locale);
    assert.match(greeting, /@Setall/, locale);
    assert.match(greeting, /`help`/, locale);
    assert.doesNotMatch(greeting, /\b7\b|7 days|7 天|7 dias|7 Tage/i, locale);
    assert.doesNotMatch(greeting, /guests?|访客|convidados|Gäste/i, locale);
    assert.doesNotMatch(greeting, /don't need to mention|不用 @|não precisa me mencionar|admin|管理员|administrador/i, locale);
    if (locale !== "en") assert.doesNotMatch(greeting, /\bcoworker\b/i, locale);

    const welcome = SLACK_DM_WELCOME[locale].join("\n\n");
    assert.equal(welcome.split("\n").filter((line) => line.startsWith("• ")).length, 3, locale);
    assert.match(welcome, /`help`/, locale);
    assert.match(welcome, /`\/invite @Setall`/, locale);
    if (locale !== "en") assert.doesNotMatch(welcome, /\bcoworker\b/i, locale);

    assert.ok(isSlackRefusal(SLACK_REFUSAL.guest[locale]), locale);
    assert.match(SLACK_REFUSAL.guest[locale], guestEmail[locale], locale);
    assert.doesNotMatch(SLACK_REFUSAL.guest[locale], /can't use Setall yet|暂时不能使用|ainda não podem usar|noch nicht nutzen/i, locale);

    const text = SLACK_REFUSAL.unknown[locale];
    for (const copy of Object.values(SLACK_REFUSAL)) assert.ok(isSlackRefusal(copy[locale]), copy[locale]);
    assert.ok(isSlackRefusal(slackGuestRefusal(locale, "Ada Admin, Grace Admin")), locale);
    assert.ok(isSlackRefusal(slackGuestRefusal(locale, "Ada Admin").replaceAll("Setall", "Waka")), locale);
    assert.ok(isSlackRefusal(SLACK_REFUSAL.outside[locale].replaceAll("Setall", "Waka")), locale);
    for (const kind of ["outside", "noTeam", "removed"] as const) assert.doesNotMatch(SLACK_REFUSAL[kind][locale], /https?:|@/, locale);
    for (const variant of Object.values(SLACK_EXTERNAL_NOTICE)) {
      const copy = variant[locale].replace("USER", "UINVITER");
      assert.ok(isSlackRefusal(variant[locale].replace("<@USER>", "<@UONE> <@UTWO|name> <@UTHREE>")), locale);
      assert.ok(isSlackRefusal(copy), locale);
      assert.ok(isSlackRefusal(copy.replace("UINVITER", "UINVITER|name")), locale);
      assert.doesNotMatch(copy, /https?:/);
    }
    assert.doesNotMatch(text, /https?:/);
    assert.doesNotMatch(text, /email|邮箱|e-mail/i, locale);
  }
  for (const earlier of [
    "Hi! Waka is currently set to respond to team members only in this channel. A team admin can manage external access at <https://openwaka.com/channels>.",
    "Slack guests need a verified Waka team account with the same email to use Waka.", "Slack 访客需要拥有同邮箱的已验证 Waka 团队账号才能使用 Waka。",
    "Convidados do Slack precisam de uma conta de equipe verificada na Waka com o mesmo e-mail para usar a Waka.",
    "Slack-Gäste benötigen ein verifiziertes Waka-Teamkonto mit derselben E-Mail-Adresse, um Waka zu nutzen.",
  ]) assert.ok(isSlackRefusal(earlier), earlier);
});

type AccessMessage = { channel: string; text: string; ts: string; user?: string; thread_ts?: string; blocks?: string };

async function accessFixture(t: TestContext, count = 2) {
  t.mock.property(process, "env", { ...process.env, FLAGS: "", WAKA_MULTI_TEAM: "0",
    WAKA_FLAG_SLACK_EXTERNAL_UX: orgId, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId });
  const connection = await connect();
  const users = Array.from({ length: count + 1 }, (_, i) => {
    const id = randomUUID();
    return { id, email: id + "@example.test", emailVerified: true, name: i ? "Private Admin" : "Member" };
  });
  await db.insert(tables.user).values(users);
  await db.insert(tables.member).values(users.map(({ id }, i) => ({
    organizationId: orgId, id: randomUUID(), userId: id, role: i ? "admin" : "member", createdAt: new Date(100 + i),
  })));
  const disconnect = async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  };
  t.after(async () => {
    await disconnect();
    await db.delete(tables.slackChannelPolicy).where(eq(tables.slackChannelPolicy.organizationId, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, users.map(u => u.id)));
  });

  const state = { external: true, joined: true, inviter: "UMEMBER", history: "", reads: 0, limit: 0, fail: false, inactive: "", present: [] as string[] };
  const sent: AccessMessage[] = [];
  const edits: AccessMessage[] = [];
  const privateReplies: AccessMessage[] = [];
  const questions: { channel: string }[] = [];
  const answered: { address: string; text: string; attributes: Record<string, string> }[] = [];
  const dms = () => sent.filter(m => m.channel.startsWith("U"));
  const notices = (channel: string) => sent.filter(m => m.channel === channel);
  let seq = 10;
  const timestamp = () => slackTs(Date.now(), ++seq);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).replace("https://slack.com/api/", "");
    const raw = String(init?.body ?? "");
    const fields = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const channel = fields.channel;
    if (operation === "conversations.info") return Response.json({ ok: true, channel: {
      id: channel, is_ext_shared: state.external, is_member: state.joined, is_channel: true, is_private: false,
    } });
    if (operation === "conversations.members") return Response.json({ ok: true, members: ["UBOT", state.inviter, ...state.present] });
    if (operation === "chat.getPermalink") return Response.json({ ok: true, permalink: "https://team.slack.test/p" + fields.message_ts });
    if (operation === "conversations.replies") return Response.json({ ok: true, messages: [
      ...questions.filter(m => m.channel === channel), ...sent.filter(m => m.channel === channel).map(m => ({ ...m, user: "UBOT" })),
    ] });
    if (operation === "conversations.history") {
      state.reads++;
      state.limit = Number(fields.limit);
      return Response.json({ ok: true, messages: [
        { subtype: "channel_join", user: "UOTHER", inviter: "UMEMBER" },
        { subtype: "channel_join", user: "UBOT", inviter: state.history },
      ] });
    }
    if (operation === "users.info" || operation === "users.lookupByEmail") {
      const index = fields.user ? fields.user === "UMEMBER" ? 0 : Number(fields.user.slice(6)) : users.findIndex(u => u.email === fields.email);
      if (index === -1) return Response.json({ ok: false, error: "users_not_found" });
      const id = fields.user ?? "UADMIN" + index;
      return Response.json({ ok: true, user: {
        id, team_id: id === "UOUTSIDE" ? "TOUTSIDE" : teamId, is_restricted: id === "UGUEST", deleted: id === state.inactive,
        profile: { email: users[index]?.email ?? users[0].email },
      } });
    }
    const ts = fields.ts ?? timestamp();
    if (operation === "chat.postMessage") {
      if (channel.startsWith("U") && state.fail) throw Error("unreachable");
      sent.push({ ...fields, ts });
    }
    if (operation === "chat.postEphemeral") privateReplies.push(fields);
    if (operation === "chat.update") edits.push(fields);
    return Response.json({ ok: true, ts, message_ts: ts, channel: channel?.startsWith("U") ? "D" + channel : channel });
  });
  const deliver = async (event: object) => {
    const authorizations = [{ team_id: teamId, user_id: "UBOT", is_bot: true }];
    const request = slackRequest(eventBody(event, { event_id: randomUUID(), authorizations }), { signedWith: secret });
    const tasks: Promise<unknown>[] = [];
    const response = await slackPostRoute.handler(request, {
      ...args, from: () => ({ send: never, respond: never, cancel: never }), waitUntil: (task: Promise<unknown>) => tasks.push(task),
    } as unknown as RouteHandlerArgs<SlackChannelState>);
    assert.equal(response.status, 200);
    await Promise.all(tasks);
  };
  const join = async (channel: string, inviter?: string) => {
    await deliver({ type: "member_joined_channel", channel_type: "C", user: "UBOT", channel, inviter });
    sent.length = 0;
  };
  const mention = (channel: string, thread_ts?: string, ts = timestamp(), user = "UOUTSIDE") => {
    const event = { type: "app_mention", team: teamId, user, channel, text: "<@UBOT> private question", ts, thread_ts };
    questions.push(event);
    return deliver(event);
  };
  const click = async (message: AccessMessage, user: string, label: string) => {
    const blocks = JSON.parse(message.blocks!);
    const action = blocks[1].elements.find((b: { text: { text: string } }) => b.text.text === label);
    assert.ok(action, label);
    const channel = message.channel.startsWith("U") ? "D" + message.channel : message.channel;
    const payload = { type: "block_actions", api_app_id: appId, team: { id: teamId }, user: { id: user },
      channel: { id: channel }, message: { ts: message.ts, blocks }, actions: [action] };
    const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
    const tasks: Promise<unknown>[] = [];
    const response = await slackPostRoute.handler(slackRequest(body, { signedWith: secret, contentType: "application/x-www-form-urlencoded" }), {
      ...args, waitUntil: (task: Promise<unknown>) => tasks.push(task), resolveSession: async () => undefined,
      from: (address: string) => ({ respond: never, cancel: never,
        send: async (message: unknown, options: { auth: { attributes: Record<string, string> } }) => {
          answered.push({ address, text: JSON.stringify(message), attributes: options.auth.attributes });
        } }),
    } as unknown as RouteHandlerArgs<SlackChannelState>);
    assert.equal(response.status, 200);
    // Eve hands over the question in a task of its own.
    for (let i = 0; i < tasks.length; i++) await tasks[i];
  };
  const policy = (slackChannelId: string) => db.query.slackChannelPolicy.findFirst({ where: { organizationId: orgId, slackChannelId } });
  return { connection, state, join, mention, click, sent, edits, privateReplies, answered, questions, notices, dms, users, policy, disconnect };
}

test("Slack DMs tell admins outside the channel who asked, what and where, in each team language", async t => {
  const w = await accessFixture(t, 1);
  t.after(async () => { await db.update(tables.organization).set({ replyLanguage: null }).where(eq(tables.organization.id, orgId)); });
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    await db.update(tables.organization).set({ replyLanguage: locale }).where(eq(tables.organization.id, orgId));
    const channel = "C" + locale.toUpperCase().replace("-", "");
    await w.join(channel, "UGUEST");
    w.state.inviter = "UGUEST";
    await w.mention(channel);
    const dm = w.dms()[0];
    const page = DICTIONARY[locale];
    assert.ok(dm.text.includes(page.slackChannelsColWho) && dm.text.includes(page.slackChannelsPlusExternal), locale);
    assert.ok(dm.text.includes("<@UOUTSIDE>") && dm.text.includes(`<#${channel}>`) && dm.text.includes("\n> private question\n<https://team.slack.test/p"), locale);
    assert.equal(w.notices(channel)[0].text, SLACK_EXTERNAL_NOTICE.asked[locale].replace("USER", "UADMIN1"));
  }
  assert.equal(w.state.reads, 0);
});

test("Slack asks once per channel and day, by DM to the first ten active admins when none is in the channel", async t => {
  const w = await accessFixture(t, 12);
  const channel = "CASK";
  await w.join(channel, "UOLD");
  await w.join(channel, "UMEMBER");
  w.state.inactive = "UADMIN1";
  const events = captureProductEvents(t);
  await Promise.all([w.mention(channel), w.mention(channel), w.mention(channel)]);
  const [ask] = w.notices(channel);
  assert.equal(w.notices(channel).length, 1);
  assert.equal(w.state.reads, 0);
  assert.equal(ask.text, SLACK_EXTERNAL_NOTICE.asked.en.replace("<@USER>", "<@UADMIN2> <@UADMIN3> <@UADMIN4>"));
  assert.equal(ask.blocks, undefined);
  assert.equal(await followsSlackThread(w.connection, channel, ask.thread_ts!), false);
  assert.equal(w.privateReplies.length, 2);
  // Slack hides a private notice sent into a thread that has no replies yet.
  assert.ok(w.privateReplies.every(m => !m.thread_ts));
  await w.mention(channel, ask.thread_ts);
  assert.equal(w.privateReplies.at(-1)!.thread_ts, ask.thread_ts);
  assert.equal(w.privateReplies.at(-1)!.text, SLACK_EXTERNAL_NOTICE.followUp.en.replace("<@USER>", "<@UADMIN2> <@UADMIN3> <@UADMIN4>"));
  // Slack sends a message again when the first delivery is slow. Both the public and the private notice appear once.
  await w.mention(channel, undefined, ask.thread_ts);
  await w.mention(channel, undefined, "1800000000.000001");
  await w.mention(channel, undefined, "1800000000.000001");
  assert.equal(w.privateReplies.length, 4);
  const where = { keyPrefix: SLACK_ACCESS_PREFIX, cacheKey: w.connection.id + ":" + channel };
  const row = await db.query.chatStateCache.findFirst({ where }).then(requireRow);
  assert.equal(row.expiresAt!.getTime() - row.updatedAt.getTime(), 86_400_000);
  assert.deepEqual(w.dms().map(m => m.channel).sort(), Array.from({ length: 10 }, (_, i) => "UADMIN" + (i + 2)).sort());
  const dm = w.dms()[0];
  assert.match(dm.text, /<@UOUTSIDE>.*<#CASK>[^]*private question[^]*<@UMEMBER> added Setall[^]*Who can prompt.*\+ External.*credits.*everyone/);
  const next = async () => {
    let event = await events.next();
    while (event.event !== "waka_slack_external_access") event = await events.next();
    return ownProperties(event);
  };
  assert.deepEqual(await next(), { product: "waka", source: "slack", org_id: orgId, action: "direct_message", outcome: "delivered" });
  await w.click(dm, dm.channel, "Not now");
  const [answered, thread] = w.edits.slice(-2);
  assert.match(answered.text, /Not now/);
  assert.deepEqual([thread.channel, thread.ts, thread.text], [channel, ask.ts, SLACK_EXTERNAL_NOTICE.declined.en.replace("USER", dm.channel)], "the thread learns the answer too");
  await w.mention(channel);
  assert.equal(w.privateReplies.at(-1)!.text, SLACK_EXTERNAL_NOTICE.followUp.en.replace("USER", dm.channel));
  assert.equal(await w.policy(channel), undefined);
  assert.equal((await next()).outcome, "dismissed");
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() WHERE key_prefix = ${where.keyPrefix} AND cache_key = ${where.cacheKey}`);
  await w.mention(channel);
  assert.equal(w.notices(channel).length, 2);
});

test("Slack asks admins in the channel first, and their decision in the thread answers the question", async t => {
  const w = await accessFixture(t, 5);
  const label = (m: AccessMessage) => JSON.parse(m.blocks!)[1].elements.map((b: { text: { text: string } }) => b.text.text);
  w.state.present = ["UADMIN2", "UADMIN3", "UADMIN4", "UADMIN5", "UGUEST"];
  await w.join("CHERE", "UADMIN5");
  w.state.inviter = "UADMIN5";
  const events = captureProductEvents(t);
  await w.mention("CHERE");
  let event = await events.next();
  while (event.event !== "waka_slack_external_access") event = await events.next();
  assert.deepEqual(ownProperties(event), { product: "waka", source: "slack", org_id: orgId, action: "mention", outcome: "delivered" });
  const [notice] = w.notices("CHERE");
  assert.equal(notice.text, SLACK_EXTERNAL_NOTICE.here.en.replace("<@USER>", "<@UADMIN5> <@UADMIN2> <@UADMIN3>"), "the admin who added Setall comes first");
  assert.deepEqual(label(notice), ["Turn on", "Not now"]);
  assert.match(JSON.parse(notice.blocks!)[1].elements[0].confirm.text.text, /credits.*everyone/);
  assert.equal(w.dms().length, 0);
  await w.mention("CHERE");
  assert.equal(w.privateReplies.at(-1)!.text, SLACK_EXTERNAL_NOTICE.followUp.en.replace("<@USER>", "<@UADMIN5> <@UADMIN2> <@UADMIN3>"));
  for (const person of ["UOUTSIDE", "UGUEST", "UMEMBER"]) {
    await w.click(notice, person, "Turn on");
    assert.equal(w.privateReplies.at(-1)!.user, person);
    assert.match(w.privateReplies.at(-1)!.text, /Only admins/);
  }
  assert.equal(await w.policy("CHERE"), undefined);
  // An admin Waka did not name can decide as well.
  await Promise.all(["UADMIN1", "UADMIN2"].map(admin => w.click(notice, admin, "Turn on")));
  assert.equal((await w.policy("CHERE").then(requireRow)).allowExternalPrompt, true);
  assert.equal(w.notices("CHERE").length, 1);
  assert.deepEqual([...new Set(w.edits.map(m => [m.ts, m.text].join()))], [[notice.ts, SLACK_EXTERNAL_NOTICE.enabled.en.replace("USER", "UBOT")].join()]);
  assert.equal(w.answered.length, 1);

  await w.mention("CNOTNOW");
  const [declined] = w.notices("CNOTNOW");
  await w.click(declined, "UADMIN2", "Not now");
  assert.equal(w.edits.at(-1)!.text, SLACK_EXTERNAL_NOTICE.declined.en.replace("USER", "UADMIN2"));
  assert.equal(await w.policy("CNOTNOW"), undefined);
  await w.mention("CNOTNOW");
  assert.equal(w.privateReplies.at(-1)!.text, SLACK_EXTERNAL_NOTICE.followUp.en.replace("USER", "UADMIN2"));
});

test("Slack rechecks the admin, installation and joined external room before opening access from a DM", async t => {
  const w = await accessFixture(t);
  const channel = "CSELF";
  w.state.history = "UMEMBER";
  await w.mention(channel);
  assert.equal(w.state.reads, 1);
  assert.deepEqual(w.dms().map(m => m.channel), ["UADMIN1", "UADMIN2"]);
  const approve = () => w.click(w.dms()[0], "UADMIN1", "Turn on");
  const role = (role: string) => db.update(tables.member).set({ role }).where(eq(tables.member.userId, w.users[1].id));
  await role("member");
  await approve();
  assert.equal(await w.policy(channel), undefined);
  await role("admin");
  w.state.external = false;
  await approve();
  w.state.external = true;
  w.state.joined = false;
  await approve();
  w.state.joined = true;
  assert.equal(await w.policy(channel), undefined);
  assert.equal(w.notices(channel).length, 1);
  await w.disconnect();
  await approve();
  const replacement = await connect();
  await approve();
  assert.equal(await w.policy(channel), undefined);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, replacement.id));
});

test("Slack falls back to DMs, saves the web policy once, updates the notice and answers the waiting question", async t => {
  const w = await accessFixture(t);
  const channel = "CFALLBACK";
  const root = slackTs(Date.now() - 5_000);
  await db.insert(tables.slackChannelPolicy).values({ organizationId: orgId, slackTeamId: teamId, slackChannelId: channel, threadReplyMode: "auto", newPostsMode: "auto" });
  await w.mention(channel, root);
  assert.equal(w.notices(channel)[0].text, SLACK_EXTERNAL_NOTICE.asked.en.replace("<@USER>", "<@UADMIN1> <@UADMIN2>"));
  assert.equal(w.dms().length, 2);
  const approve = (dm: AccessMessage) => w.click(dm, dm.channel, "Turn on");
  const events = captureProductEvents(t);
  await Promise.all(w.dms().map(approve));
  await approve(w.dms()[0]);
  const changed = await events.next();
  assert.equal(changed.event, "waka_channel_policy_changed");
  assert.equal(changed.properties.external_prompt, true);
  await events.none();
  const saved = await w.policy(channel).then(requireRow);
  assert.deepEqual(normalizeSlackChannelPolicy(saved), normalizeSlackChannelPolicy({
    ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPromptOverride: true, allowExternalPrompt: true, newPostsMode: "auto",
  }));
  // The notice itself changes and Waka answers the first question once, however many admins press.
  const [notice] = w.notices(channel);
  assert.equal(w.notices(channel).length, 1);
  assert.deepEqual(w.edits.filter(m => m.channel === channel).map(m => [m.ts, m.text]), [[notice.ts, SLACK_EXTERNAL_NOTICE.enabled.en.replace("USER", "UBOT")]]);
  assert.equal(w.answered.length, 1);
  assert.match(w.answered[0].text, /private question/);
  assert.match(w.answered[0].text, /without asking them to repeat it/);
  assert.partialDeepStrictEqual(w.answered[0].attributes, { slackUserId: "UOUTSIDE", slackExternalSender: "true" });
  assert.ok(w.answered[0].address.includes(root));
  assert.equal(w.edits.filter(m => m.text.includes("already on")).length, 2);
  assert.ok(w.edits.some(m => /<@UADMIN\d> turned on/.test(m.text)));
});

test("Slack asks the person to repeat a question that was deleted before an admin turned on outside access", async t => {
  const w = await accessFixture(t, 1);
  await w.mention("CDELETED");
  w.questions.length = 0;
  await db.execute(sql`DELETE FROM chat_state_cache WHERE cache_key LIKE ${w.connection.id + ":CDELETED:%"}`);
  await w.click(w.dms()[0], "UADMIN1", "Turn on");
  assert.equal(w.answered.length, 0);
  assert.equal(w.edits.find(m => m.channel === "CDELETED")!.text, SLACK_EXTERNAL_NOTICE.askAgain.en.replace("USER", "UBOT"));
});

test("Slack uses the shared unlisted history quota and never starts a request outside a joined external channel", async t => {
  const w = await accessFixture(t, 1);
  process.env.WAKA_MULTI_TEAM = "1";
  process.env.SLACK_MARKETPLACE_APPROVED = "0";
  w.state.history = "UMEMBER";
  w.state.external = false;
  await w.mention("CINTERNAL");
  w.state.external = true;
  w.state.joined = false;
  await w.mention("CGONE");
  assert.equal(w.dms().length, 0);
  assert.equal(w.state.reads, 0);
  w.state.joined = true;
  await w.mention("COLD");
  await w.mention("COTHEROLD");
  assert.equal(w.state.reads, 1);
  assert.equal(w.state.limit, 15);
  assert.match(w.dms()[0].text, /<@UMEMBER> added Setall/);
  assert.doesNotMatch(w.dms()[1].text, /added Setall/);
  assert.equal(w.notices("COTHEROLD")[0].text, SLACK_EXTERNAL_NOTICE.asked.en.replace("USER", "UADMIN1"));
  assert.equal(w.dms().length, 2);
});

test("Slack skips an inviter who left, never claims failed delivery and checks old join history only once", async t => {
  const w = await accessFixture(t);
  w.state.history = "UMEMBER";
  w.state.inviter = "UOTHER";
  w.state.fail = true;
  await w.mention("CLEFT");
  assert.equal(w.notices("CLEFT")[0].text, SLACK_REFUSAL.unknown.en);
  assert.equal(w.notices("CLEFT")[0].blocks, undefined);
  assert.equal(w.state.reads, 1);
  const window = await db.query.chatStateCache.findFirst({ where: { keyPrefix: SLACK_ACCESS_PREFIX, cacheKey: w.connection.id + ":CLEFT" } }).then(requireRow);
  assert.ok(window.expiresAt!.getTime() - Date.now() <= 600_000, "an unanswered request is tried again soon");
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() WHERE key_prefix = ${SLACK_ACCESS_PREFIX} AND cache_key = ${w.connection.id + ":CLEFT"}`);
  w.state.fail = false;
  await w.mention("CLEFT");
  assert.equal(w.state.reads, 1);
  assert.equal(w.dms().length, 2);
  assert.equal(w.notices("CLEFT")[1].text, SLACK_EXTERNAL_NOTICE.asked.en.replace("<@USER>", "<@UADMIN1> <@UADMIN2>"));
  process.env.WAKA_FLAG_SLACK_EXTERNAL_UX = "off";
  await w.mention("CLEGACY");
  assert.equal(w.privateReplies.at(-1)?.text, SLACK_REFUSAL.legacy.en);
  assert.equal(w.dms().length, 2);
});

test("Slack tells each sender who can end a pause in external channels", async t => {
  const w = await accessFixture(t);
  process.env.BETTER_AUTH_URL = "https://waka.test";
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.id, w.connection.id));
  const ask = async (user: string, thread?: string) => {
    await w.mention("CPAUSE", thread, undefined, user);
    return w.privateReplies.at(-1)!;
  };
  const paused = SLACK_EXTERNAL_NOTICE.paused.en;
  const admin = await ask("UADMIN1");
  assert.equal(admin.user, "UADMIN1");
  assert.match(admin.text.slice(paused.length), /^ You can turn it back on in <https:\/\/waka\.test\/channels[^|]*\|Chat apps> → Slack\.$/);
  const member = await ask("UMEMBER");
  assert.equal(member.text, `${paused} Ask an admin (${await adminNames(orgId)}) to turn it back on.`);
  assert.match(member.text, /Private Admin/);
  const outsider = await ask("UOUTSIDE", "1700.1");
  assert.equal(outsider.text, SLACK_REFUSAL.outside.en, "an outsider learns nothing about the team");
  assert.deepEqual([admin, member, outsider].map(notice => notice.thread_ts), [undefined, undefined, "1700.1"]);
  assert.equal(w.privateReplies.length, 3);
  assert.equal(w.sent.length, 0);
});

test("Slack tells someone it does not know in a DM how to join, and a removed member how to come back", async t => {
  t.mock.property(process, "env", { ...process.env, FLAGS: "", WAKA_FLAG_SLACK_EXTERNAL_UX: orgId, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId });
  const connection = await connect();
  const removed = { organizationId: orgId, email: placeholderEmail(teamId, "UREMOVED") };
  await db.insert(tables.slackAutoJoinBlock).values(removed);
  t.after(async () => {
    await db.delete(tables.slackAutoJoinBlock).where(eq(tables.slackAutoJoinBlock.email, removed.email));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  const sent: [string, Record<string, string>][] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1)!;
    const raw = String(init?.body ?? "");
    const fields = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (operation === "users.info") return Response.json({ ok: true, user: {
      id: fields.user, team_id: fields.user === "UREMOVED" ? teamId : "TOTHER", is_restricted: fields.user === "UOTHERGUEST", profile: {},
    } });
    if (operation === "conversations.info") return Response.json({ ok: true, channel: { id: fields.channel, is_channel: true, is_ext_shared: true, is_member: true } });
    if (operation.startsWith("chat.post")) sent.push([operation, fields]);
    return Response.json({ ok: true, ts: slackTs(Date.now(), sent.length), message_ts: slackTs(Date.now(), sent.length) });
  });
  const pending: Promise<unknown>[] = [];
  const ask = async (user: string, channel: string) => {
    const dm = channel.startsWith("D");
    const body = eventBody({ type: dm ? "message" : "app_mention", channel_type: dm ? "im" : "channel", team: teamId, user, channel,
      ts: slackTs(Date.now(), 40 + sent.length), text: dm ? "hello" : "<@UBOT> hello" },
    { event_id: randomUUID(), authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }] });
    assert.equal((await slackPostRoute.handler(slackRequest(body, { signedWith: secret }), {
      ...args, from: () => ({ send: never, respond: never, cancel: never }), waitUntil: (task: Promise<unknown>) => { pending.push(task); },
    } as unknown as RouteHandlerArgs<SlackChannelState>)).status, 200);
    await Promise.all(pending.splice(0));
    const [operation, fields] = sent.at(-1)!;
    return [operation, fields.text];
  };
  assert.deepEqual(await ask("USTRANGE", "DSTRANGE"), ["chat.postMessage", SLACK_REFUSAL.noTeam.en]);
  assert.deepEqual(await ask("UREMOVED", "DREMOVED"), ["chat.postMessage", SLACK_REFUSAL.removed.en]);
  assert.deepEqual(await ask("UREMOVED", "CREMOVED"), ["chat.postEphemeral", SLACK_REFUSAL.removed.en], "a room is not told who left the team");
  assert.deepEqual(await ask("UOTHERGUEST", "CREMOVED"), ["chat.postMessage", SLACK_REFUSAL.outside.en], "another company's guest is not asked to join");
  assert.equal(sent.length, 4);
});

test("Slack resolves a distinct token per workspace and fails closed without a known workspace", async (t) => {
  const first = await connect();
  const second = await connect(otherOrg, "TSECOND", appId, "xoxb-second");
  t.after(async () => { await db.delete(tables.slackConnection).where(inArray(tables.slackConnection.id, [first.id, second.id])); });
  assert.equal(await resolveSlackBotToken({ teamId }), botToken);
  assert.equal(await resolveSlackBotToken({ teamId: "TSECOND" }), "xoxb-second");
  await assert.rejects(resolveSlackBotToken({ teamId: "TUNKNOWN" }), /slack_not_configured/);
  await assert.rejects(resolveSlackBotToken({}), /slack_not_configured/);
});

test("Slack accepts incoming attachments up to 100 MiB without restricting media types", () => {
  assert.partialDeepStrictEqual(slack, { adapter: { uploadPolicy: { maxBytes: 100 * 1024 * 1024, allowedMediaTypes: "*" } } });
});

const route = slack.routes.find((entry) => entry.method === "POST");
assert.ok(route && route.transport !== "websocket");
const slackPostRoute = route;
const never = () => assert.fail("This Slack payload must not dispatch a session");
const args = { from: never, resolveSession: never, waitUntil: never } as unknown as RouteHandlerArgs<SlackChannelState>;

function slackRequest(body: string, options: { contentType?: string; signedWith?: string; timestamp?: number; retry?: number; retryReason?: string } = {}) {
  const { contentType = "application/json", signedWith, timestamp = Math.floor(Date.now() / 1_000), retry, retryReason } = options;
  const headers: Record<string, string> = { "content-type": contentType };
  if (retry !== undefined) headers["x-slack-retry-num"] = String(retry);
  if (retryReason) headers["x-slack-retry-reason"] = retryReason;
  if (signedWith) {
    headers["x-slack-request-timestamp"] = String(timestamp);
    headers["x-slack-signature"] = "v0=" + createHmac("sha256", signedWith).update(`v0:${timestamp}:${body}`).digest("hex");
  }
  return new Request("http://localhost/eve/v1/slack", { method: "POST", body, headers });
}

async function post(body: string, options?: Parameters<typeof slackRequest>[1]) {
  const tasks: Promise<unknown>[] = [];
  const response = await slackPostRoute.handler(slackRequest(body, options), { ...args, waitUntil: task => { tasks.push(task); } });
  await Promise.all(tasks);
  return response;
}

function eventBody(event: object, overrides: object = {}) {
  return JSON.stringify({ type: "event_callback", api_app_id: appId, team_id: teamId, event, ...overrides });
}

test("Slack echoes only signed URL verification challenges before a team connects", async () => {
  const body = JSON.stringify({ type: "url_verification", challenge: "slack-challenge" });
  assert.equal((await post(body)).status, 401);
  assert.equal((await post(body, { signedWith: "forged" })).status, 401);
  const response = await post(body, { signedWith: secret });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "slack-challenge");
});

test("Slack verifies JSON and form payloads against the deployment signing secret", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const body = eventBody({ type: "team_join" });
  assert.equal((await post(body, { signedWith: secret })).status, 200);
  assert.equal((await post(body)).status, 401);
  assert.equal((await post(body, { signedWith: "forged" })).status, 401);
  assert.equal((await post(body, { signedWith: secret, timestamp: Math.floor(Date.now() / 1_000) - 301 })).status, 401);

  const formBody = new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", api_app_id: appId, team: { id: teamId }, actions: [] }) }).toString();
  const options = { contentType: "application/x-www-form-urlencoded", signedWith: secret };
  assert.equal((await post(formBody, options)).status, 200);
  assert.equal((await post(formBody, { ...options, signedWith: "forged" })).status, 401);
});

test("Slack acknowledges signed messages and interactions without a matching installation", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const fetch = t.mock.method(globalThis, "fetch", never);
  const message = { type: "app_mention", user: "USLACK", channel: "CLOCAL", ts: "1796000010.000001", text: "<@UBOT> hello" };
  const unconnected = eventBody(message, { team_id: "TUNKNOWN" });
  const wrongApp = eventBody(message, { api_app_id: "AUNKNOWN" });
  const interaction = new URLSearchParams({ payload: JSON.stringify({
    type: "block_actions", api_app_id: "AUNKNOWN", team: { id: teamId }, user: { id: "USLACK" },
    channel: { id: "CLOCAL" }, message: { ts: message.ts }, actions: [{ action_id: "approve", value: "yes" }],
  }) }).toString();

  for (const [body, contentType] of [
    [unconnected, "application/json"], [wrongApp, "application/json"], [interaction, "application/x-www-form-urlencoded"],
  ]) {
    const options = { signedWith: secret, contentType };
    await slackWebhookContext.run({}, async () => {
      assert.equal(await verifySlackWebhook(slackRequest(body, options), body), true);
      assert.equal(slackWebhookContext.getStore()?.connection, undefined);
    });
    // The route's test args fail if Eve tries to open a session or schedule a turn.
    assert.equal((await post(body, options)).status, 200);
  }
  assert.equal(await verifySlackWebhook(slackRequest(unconnected, { signedWith: "forged" }), unconnected), false);
  assert.equal((await post(unconnected, { signedWith: "forged" })).status, 401);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Slack deletes a connection only for a signed uninstall or revocation of its bot", async () => {
  const connection = await connect();
  const exists = () => db.query.slackConnection.findFirst({ where: { id: connection.id }, columns: { id: true } }).then((row) => row ?? null);
  const uninstall = eventBody({ type: "app_uninstalled" });
  assert.equal((await post(uninstall, { signedWith: "forged" })).status, 401);
  assert.ok(await exists());
  await post(eventBody({ type: "tokens_revoked", tokens: { bot: ["UOTHER"], oauth: ["UBOT"] } }), { signedWith: secret });
  assert.ok(await exists());
  assert.equal((await post(eventBody({ type: "tokens_revoked", tokens: { bot: ["UBOT"] } }), { signedWith: secret })).status, 200);
  assert.equal(await exists(), null);
  const reinstalled = await connect();
  const ts = slackTs(Date.now());
  await hydrateSlackThreadCache(reinstalled.id, "CTEST", ts, [{ ts, text: "cached" }], true);
  await recordWakaSlackPost(reinstalled.id, "CTEST", ts, ts);
  assert.ok(await readWakaSlackPost(reinstalled.id, "CTEST", ts));
  assert.equal(await claimSlackHomeWelcome(reinstalled.id, "UOPENED"), true);
  assert.equal((await homeWelcomes(reinstalled.id)).length, 1);
  assert.equal((await post(uninstall, { signedWith: secret })).status, 200);
  assert.deepEqual(await homeWelcomes(reinstalled.id), []);
  assert.equal(await readWakaSlackPost(reinstalled.id, "CTEST", ts), null);
  assert.equal(await readSlackThreadCache(reinstalled.id, "CTEST", ts), null);
  assert.equal(await db.query.slackConnection.findFirst({ where: { id: reinstalled.id } }).then((row) => row ?? null), null);
});

test("Slack removes a revoked outbound credential without removing a replacement saved during the call", async (t) => {
  const first = await connect();
  await resolveSlackBotToken({ teamId });
  const apiUrl = "https://slack.com/api/chat.postMessage";
  const init = { headers: { authorization: `Bearer ${botToken}` } };
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    await db
      .update(tables.slackConnection)
      .set({ botTokenSealed: sealChannelSecret("xoxb-new") })
      .where(eq(tables.slackConnection.id, first.id))
      .returning()
      .then(([row]) => requireRow(row));
    invalidateSlackConnections();
    return Response.json({ ok: false, error: "account_inactive" });
  });
  await fetchSlack(apiUrl, init);
  assert.equal(await resolveSlackBotToken({ teamId }), "xoxb-new");
  fetch.mock.mockImplementation(async () => Response.json({ ok: false, error: "invalid_auth" }));
  await fetchSlack(apiUrl, { headers: { authorization: "Bearer xoxb-new" } });
  await assert.rejects(resolveSlackBotToken({ teamId }), /slack_not_configured/);
});

/** A Slack ts for an instant: seconds, then a sequence suffix. */
const slackTs = (ms: number, sequence = 1) => `${Math.floor(ms / 1_000)}.${String(sequence).padStart(6, "0")}`;

test("Slack follows a thread for 7 days after Setall's latest post there, whoever else writes", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const now = Date.now();
  const identity = { botUserId: "UBOT", appId };
  const root = slackTs(now - 8 * 86_400_000);
  // Only people wrote in this thread.
  await recordSlackInboundEvent(connection, { type: "event_callback", event: { type: "message", channel: "CFOLLOW", user: "UPERSON", ts: root, text: "hi" } });
  assert.equal(await followsSlackThread(connection, "CFOLLOW", root), false);
  // Waka's reply 8 days ago no longer counts; another app's bot never does.
  await recordSlackOutboundMessage(connection.id, identity, "chat.postMessage", { channel: "CFOLLOW", thread_ts: root, text: "old" }, { ok: true, ts: slackTs(now - 8 * 86_400_000, 2) });
  await recordSlackInboundEvent(connection, { type: "event_callback", event: { type: "message", subtype: "bot_message", channel: "CFOLLOW", bot_id: "BOTHER", app_id: "AOTHER", thread_ts: root, ts: slackTs(now - 60_000, 3), text: "other bot" } });
  assert.equal(await followsSlackThread(connection, "CFOLLOW", root), false);
  // A post within the window, recorded either from Waka's own call or from Slack's echo of it, starts following.
  await recordSlackInboundEvent(connection, { type: "event_callback", event: { type: "message", channel: "CFOLLOW", user: "UBOT", bot_id: "BWAKA", app_id: appId, thread_ts: root, ts: slackTs(now - SLACK_FOLLOW_MS + 60_000, 4), text: "scheduled result" } });
  // A new access notice in Slack's history must neither cancel nor extend the normal reply's window.
  await hydrateSlackThreadCache(connection.id, "CFOLLOW", root, [
    { ts: slackTs(now, 5), thread_ts: root, user: "UBOT", text: SLACK_REFUSAL.unknown.zh },
  ], true);
  assert.equal(await followsSlackThread(connection, "CFOLLOW", root, now), true);
  assert.equal(await followsSlackThread(connection, "CFOLLOW", root, now + 2 * 60_000), false);
  assert.equal(await followsSlackThread(connection, "COTHER", root), false);
});

test("Slack greets a channel Setall joins once, in the team's reply language, and follows the greeting's thread", async (t) => {
  const connection = await connect();
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row));
    await db.update(tables.organization).set({ replyLanguage: null }).where(eq(tables.organization.id, orgId));
  });
  const posts: Record<string, string>[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    assert.equal(url, "https://slack.com/api/chat.postMessage");
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    const ts = slackTs(Date.now(), posts.length + 1);
    posts.push({ ...fields, ts });
    return Response.json({ ok: true, channel: fields.channel, ts, message: { text: fields.text, user: "UBOT", app_id: appId } });
  });
  const joined = (user: string, channel: string, channelType: string) =>
    eventBody({ type: "member_joined_channel", user, channel, channel_type: channelType, team: teamId }, { event_id: randomUUID() });

  await db.update(tables.organization).set({ replyLanguage: "zh" }).where(eq(tables.organization.id, orgId));
  const body = joined("UBOT", "CGREET", "C");
  assert.equal((await post(body, { signedWith: secret })).status, 200);
  assert.deepEqual(posts.map((fields) => [fields.channel, fields.text]), [["CGREET", SLACK_GREETING.zh.replace("@Setall", "<@UBOT>")]]);
  // Slack's redelivery of the same event, another member joining and a forged event post nothing.
  assert.equal((await post(body, { signedWith: secret, retry: 1 })).status, 200);
  assert.equal((await post(joined("UPERSON", "CGREET", "C"), { signedWith: secret })).status, 200);
  assert.equal((await post(joined("UBOT", "CFORGED", "C"), { signedWith: "forged" })).status, 401);
  assert.equal(posts.length, 1);
  assert.ok(await followsSlackThread(connection, "CGREET", posts[0]!.ts!));

  await db.update(tables.organization).set({ replyLanguage: null }).where(eq(tables.organization.id, orgId));
  assert.equal((await post(joined("UBOT", "GPRIVATE", "G"), { signedWith: secret })).status, 200);
  assert.deepEqual(posts.slice(1).map((fields) => [fields.channel, fields.text]), [["GPRIVATE", SLACK_GREETING.en.replace("@Setall", "<@UBOT>")]]);
});

test("Slack channel greeting lists active team tools only in verified internal channels when team accounts are enabled", async (t) => {
  const previousKey = process.env.OOMOL_PERSONAL_API_KEY;
  process.env.OOMOL_PERSONAL_API_KEY = "test-key";
  const connection = await connect();
  const userId = randomUUID();
  const memberId = randomUUID();
  await db.insert(tables.user).values({ id: userId, name: "Owner", email: `${userId}@example.com`, emailVerified: true });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "owner" });
  await db.insert(tables.connection).values([
    {
      organizationId: orgId,
      provider: "shopify",
      accountLabel: "Team Store",
      connectedByUserId: userId,
      connectedAccountId: "ca-slack-shopify",
      providerConfigId: "pc-shopify",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    },
    {
      organizationId: orgId,
      provider: "gmail",
      accountLabel: "Private Mail",
      ownerMemberId: memberId,
      connectedByUserId: userId,
      connectedAccountId: "ca-slack-gmail",
      providerConfigId: "pc-gmail",
      remoteUserId: userId,
      remoteProjectId: "proj",
      status: "active",
    },
  ]);
  await db.insert(tables.mcpServer).values({
    organizationId: orgId,
    name: "Ops MCP",
    url: "https://mcp.example.test/ops",
    enabled: true,
  });
  await db.update(tables.organization).set({ replyLanguage: "en" }).where(eq(tables.organization.id, orgId));
  t.after(async () => {
    if (previousKey === undefined) delete process.env.OOMOL_PERSONAL_API_KEY;
    else process.env.OOMOL_PERSONAL_API_KEY = previousKey;
    await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
    await db.delete(tables.mcpServer).where(eq(tables.mcpServer.organizationId, orgId));
    await db.delete(tables.member).where(eq(tables.member.id, memberId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    await db.update(tables.organization).set({ replyLanguage: null }).where(eq(tables.organization.id, orgId));
    invalidateSlackConnections();
  });

  const posts: Record<string, string>[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    if (url.pathname === "/api/conversations.info") {
      const channel = fields.channel ?? url.searchParams.get("channel") ?? "";
      if (channel === "CEXT") {
        return Response.json({ ok: true, channel: { id: channel, is_channel: true, is_private: false, is_shared: true, is_ext_shared: true } });
      }
      return Response.json({ ok: true, channel: { id: channel, is_channel: true, is_private: false, is_shared: false, is_ext_shared: false } });
    }
    if (url.pathname === "/api/conversations.members") {
      return Response.json({ ok: true, members: ["UBOT", "UINTERNAL"] });
    }
    if (url.pathname === "/api/users.list") {
      return Response.json({
        ok: true,
        members: [{ id: "UINTERNAL", team_id: teamId, deleted: false, is_bot: false, is_restricted: false, is_ultra_restricted: false }],
      });
    }
    assert.equal(url.pathname, "/api/chat.postMessage");
    const ts = slackTs(Date.now(), posts.length + 1);
    posts.push({ ...fields, ts });
    return Response.json({ ok: true, channel: fields.channel, ts, message: { text: fields.text, user: "UBOT", app_id: appId } });
  });
  const joined = (channel: string) =>
    eventBody({ type: "member_joined_channel", user: "UBOT", channel, channel_type: "C", team: teamId }, { event_id: randomUUID() });

  // Verified internal channel includes active team connector + MCP, never personal account.
  assert.equal((await post(joined("CINT"), { signedWith: secret })).status, 200);
  const internalText = posts.at(-1)?.text ?? "";
  assert.match(internalText, /Already connected for your team: Shopify \(Team Store\), Ops MCP — mention <@UBOT> here/);
  assert.doesNotMatch(internalText, /Private Mail/);

  // Joining again, or a message that could not be saved, starts a new day of saving.
  const twoDaysAgo = Date.now() - 2 * 86_400_000;
  await restartSlackSaving(connection.id, "CINT", twoDaysAgo);
  assert.equal(await savedSlackChannelForADay(connection.id, "CINT"), true);
  await post(joined("CINT"), { signedWith: secret });
  assert.equal(await savedSlackChannelForADay(connection.id, "CINT"), false);
  await restartSlackSaving(connection.id, "CINT", twoDaysAgo);
  const saving = t.mock.method(db, "transaction", async () => { throw new Error("database is busy"); });
  const ts = slackTs(Date.now(), 9);
  const lost = { type: "message", subtype: "message_changed", channel: "CINT", channel_type: "channel", team: teamId, ts, message: { ts, user: "UINTERNAL", text: "Lost" } };
  assert.equal((await post(eventBody(lost, { event_id: randomUUID() }), { signedWith: secret })).status, 200);
  saving.mock.restore();
  assert.equal(await savedSlackChannelForADay(connection.id, "CINT"), false);

  // External Slack Connect channel omits connected team tools.
  assert.equal((await post(joined("CEXT"), { signedWith: secret })).status, 200);
  assert.equal(posts.at(-1)?.text, SLACK_GREETING.en.replace("@Setall", "<@UBOT>"));

  // Legacy allowTeamAccountsInChannels=false in DB is ignored: verified internal channels still list active team tools.
  await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false }).where(eq(tables.slackConnection.id, connection.id));
  assert.equal((await post(joined("COFF"), { signedWith: secret })).status, 200);
  assert.match(posts.at(-1)?.text ?? "", /Already connected for your team: Shopify \(Team Store\), Ops MCP/);
  assert.doesNotMatch(posts.at(-1)?.text ?? "", /Private Mail/);
});

test("Slack channel greeting falls back from Auto reply language to inviter, then owner/admin, then English without creating members", async (t) => {
  const fallbackOrg = randomUUID();
  const fallbackTeam = "T" + randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
  const inviterId = randomUUID();
  const ownerId = randomUUID();
  const adminId = randomUUID();
  const inviterEmail = `${inviterId}@example.test`;
  await db.insert(tables.organization).values({ id: fallbackOrg, name: fallbackOrg, slug: fallbackOrg, replyLanguage: "de" });
  await db.insert(tables.user).values([
    { id: inviterId, email: inviterEmail, name: "Inviter", emailVerified: true, locale: "zh" },
    { id: ownerId, email: `${ownerId}@example.test`, name: "Owner", emailVerified: true, locale: "pt-BR" },
    { id: adminId, email: `${adminId}@example.test`, name: "Admin", emailVerified: true, locale: "de" },
  ]);
  await db.insert(tables.member).values([
    { id: randomUUID(), organizationId: fallbackOrg, userId: adminId, role: "admin", createdAt: new Date(1) },
    { id: randomUUID(), organizationId: fallbackOrg, userId: ownerId, role: "owner", createdAt: new Date(2) },
    { id: randomUUID(), organizationId: fallbackOrg, userId: inviterId, role: "member", createdAt: new Date(3) },
  ]);
  const connection = await connect(fallbackOrg, fallbackTeam, "AFALLBACK", "xoxb-fallback");
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, fallbackOrg));
    await db.delete(tables.user).where(inArray(tables.user.id, [inviterId, ownerId, adminId]));
    await db.delete(tables.user).where(whereSql("user", { email: { like: `slack-${fallbackTeam.toLowerCase()}-` + "%" } }));
    invalidateSlackConnections();
  });

  const posts: Record<string, string>[] = [];
  let userLookups = 0;
  let failUserInfo = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    if (url.pathname === "/api/users.info") {
      userLookups++;
      if (failUserInfo) return Response.json({ ok: false, error: "internal_error" });
      if (fields.user === "UINVITER") {
        return Response.json({ ok: true, user: { id: "UINVITER", team_id: fallbackTeam, is_restricted: false, profile: { email: inviterEmail } } });
      }
      return Response.json({ ok: true, user: { id: fields.user, team_id: fallbackTeam, is_restricted: false, profile: {} } });
    }
    assert.equal(url.pathname, "/api/chat.postMessage");
    const ts = slackTs(Date.now(), posts.length + 1);
    posts.push({ ...fields, ts });
    return Response.json({ ok: true, channel: fields.channel, ts, message: { text: fields.text, user: "UBOT", app_id: "AFALLBACK" } });
  });
  const joined = (channel: string, inviter?: string) =>
    eventBody(
      { type: "member_joined_channel", user: "UBOT", ...(inviter ? { inviter } : {}), channel, channel_type: "C", team: fallbackTeam },
      { event_id: randomUUID(), api_app_id: "AFALLBACK", team_id: fallbackTeam },
    );

  // 1. Explicit team replyLanguage wins without hitting Slack users.info.
  assert.equal((await post(joined("CEXP", "UINVITER"), { signedWith: secret })).status, 200);
  assert.equal(posts.at(-1)?.text, SLACK_GREETING.de.replace("@Setall", "<@UBOT>"));
  assert.equal(userLookups, 0);

  // 2. Auto replyLanguage follows the inviter's account locale.
  await db.update(tables.organization).set({ replyLanguage: null }).where(eq(tables.organization.id, fallbackOrg));
  assert.equal((await post(joined("CINV", "UINVITER"), { signedWith: secret })).status, 200);
  assert.equal(posts.at(-1)?.text, SLACK_GREETING.zh.replace("@Setall", "<@UBOT>"));
  assert.equal(userLookups, 1);

  // 3. Unknown Slack inviter creates no Slack-only member and falls back to owner over earlier admin.
  assert.equal((await post(joined("COWN", "UNONE"), { signedWith: secret })).status, 200);
  assert.equal(posts.at(-1)?.text, SLACK_GREETING["pt-BR"].replace("@Setall", "<@UBOT>"));
  assert.equal((await db.query.member.findMany({ where: { organizationId: fallbackOrg } })).length, 3);

  // 4. Failed users.info lookup still greets using owner/admin fallback.
  failUserInfo = true;
  await db.update(tables.user).set({ locale: null }).where(eq(tables.user.id, ownerId));
  assert.equal((await post(joined("CADM", "UERR"), { signedWith: secret })).status, 200);
  assert.equal(posts.at(-1)?.text, SLACK_GREETING.de.replace("@Setall", "<@UBOT>"));
  failUserInfo = false;

  // 5. When neither inviter nor owner/admin has a locale, fall back to English.
  await db.update(tables.user).set({ locale: null }).where(eq(tables.user.id, adminId));
  assert.equal((await post(joined("CDEF"), { signedWith: secret })).status, 200);
  assert.equal(posts.at(-1)?.text, SLACK_GREETING.en.replace("@Setall", "<@UBOT>"));
  assert.ok(connection.id);
});

const homeWelcomes = (connectionId: string) => db.query.chatStateCache.findMany({
  where: { keyPrefix: "openwaka:slack-home-welcome", cacheKey: { like: `${connectionId}:%` } }, columns: { cacheKey: true },
}).then(rows => rows.map(row => row.cacheKey.slice(connectionId.length + 1)).sort());

const openedDm = (user: string, extra: object = {}) =>
  eventBody({ type: "app_home_opened", user, channel: "D" + user, tab: "messages", event_ts: "1700000000.000100", ...extra }, { event_id: randomUUID() });

/** Slack for Messages tab opens: every person is an active full member and every DM is empty unless the test says otherwise. */
function slackHome(t: Pick<TestContext, "mock">) {
  const state = {
    calls: [] as [operation: string, fields: Record<string, string>][],
    posts: [] as Record<string, string>[],
    users: new Map<string, object>(),
    messages: new Map<string, object[]>(),
    fail: new Map<string, string>(),
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const operation = url.pathname.slice("/api/".length);
    const fields = { ...Object.fromEntries(url.searchParams), ...Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))) };
    state.calls.push([operation, fields]);
    const error = state.fail.get(operation);
    if (error) return Response.json({ ok: false, error }, { status: error === "ratelimited" ? 429 : 200, headers: { "retry-after": "60" } });
    if (operation === "users.info") {
      return Response.json({ ok: true, user: { id: fields.user, team_id: teamId, is_restricted: false, profile: {}, ...state.users.get(fields.user!) } });
    }
    if (operation === "conversations.history") return Response.json({ ok: true, messages: state.messages.get(fields.channel!) ?? [] });
    assert.equal(operation, "chat.postMessage");
    const ts = slackTs(Date.now(), state.posts.length + 1);
    state.posts.push(fields);
    return Response.json({ ok: true, channel: fields.channel, ts, message: { text: fields.text, user: "UBOT", app_id: appId } });
  });
  return state;
}

test("Slack welcomes a full member once, the first time they open an empty Messages tab", async (t) => {
  const connection = await connect();
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    await db.update(tables.organization).set({ replyLanguage: null }).where(eq(tables.organization.id, orgId));
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:slack-home-welcome'`);
    invalidateSlackConnections();
  });
  await db.update(tables.organization).set({ replyLanguage: "zh" }).where(eq(tables.organization.id, orgId));
  const home = slackHome(t);
  const events = captureProductEvents(t);
  const members = () => db.$count(tables.member, eq(tables.member.organizationId, orgId));
  const before = await members();

  // `post` fails the test if the event reaches a session, so no model runs.
  assert.equal((await post(openedDm("UNEW"), { signedWith: secret })).status, 200);
  assert.deepEqual(home.posts, [{ channel: "DUNEW", text: SLACK_DM_WELCOME.zh.join("\n\n") }]);
  assert.deepEqual(home.calls.map(([operation]) => operation), ["users.info", "conversations.history", "chat.postMessage"]);
  assert.deepEqual(home.calls[1]![1], { channel: "DUNEW", limit: "1" });
  assert.equal(await members(), before);
  const sent = await events.next();
  assert.equal(sent.event, "waka_channel_welcome_sent");
  assert.deepEqual(ownProperties(sent), { product: "waka", source: "slack", org_id: orgId, channel: "slack", trigger: "dm_opened", outcome: "success" });

  // A later open makes no Slack call at all.
  home.calls.length = 0;
  await post(openedDm("UNEW"), { signedWith: secret });
  assert.equal(home.calls.length, 0);

  // Concurrent deliveries send one message.
  await Promise.all(Array.from({ length: 4 }, () => post(openedDm("UBUSY"), { signedWith: secret })));
  assert.deepEqual(home.posts.slice(1).map(({ channel }) => channel), ["DUBUSY"]);
  await events.next();

  // Someone who already talks with Waka gets nothing and is not checked again.
  home.messages.set("DUOLD", [{ ts: "1700000000.000200", user: "UOLD", text: "hi" }]);
  await post(openedDm("UOLD"), { signedWith: secret });
  home.calls.length = 0;
  await post(openedDm("UOLD"), { signedWith: secret });
  assert.equal(home.calls.length, 0);
  assert.equal(home.posts.length, 2);
  assert.deepEqual(await homeWelcomes(connection.id), ["UBUSY", "UNEW", "UOLD"]);
  await events.none();
});

test("Slack Messages tab opens by anyone else, on another tab or redelivered send nothing", async (t) => {
  const connection = await connect();
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    await db.delete(tables.slackAutoJoinBlock).where(eq(tables.slackAutoJoinBlock.organizationId, orgId));
    invalidateSlackConnections();
  });
  const app = { botUserId: "UBOT" };
  const parse = (event: object) => parseSlackAppHomeMessagesOpen(app, JSON.parse(openedDm("UPERSON", event)));
  assert.deepEqual(parse({}), { channel: "DUPERSON", user: "UPERSON" });
  for (const event of [{ tab: "home" }, { tab: undefined }, { channel: "CROOM" }, { channel: undefined }, { user: "" }, { user: undefined },
    { user: "UBOT" }, { user: "USLACKBOT" }, { type: "message" }]) assert.equal(parse(event), null, JSON.stringify(event));
  assert.equal(parseSlackAppHomeMessagesOpen(app, null), null);
  assert.equal(parseSlackAppHomeMessagesOpen(app, { ...JSON.parse(openedDm("UPERSON")), type: "block_actions" }), null);

  const home = slackHome(t);
  for (const event of [{ tab: "home" }, { user: "UBOT" }, { user: "USLACKBOT" }]) {
    assert.equal((await post(openedDm("UPERSON", event), { signedWith: secret })).status, 200);
  }
  assert.equal((await post(openedDm("UPERSON"), { signedWith: secret, retry: 1 })).status, 200);
  assert.equal((await post(openedDm("UPERSON"), { signedWith: "forged" })).status, 401);
  assert.equal(home.calls.length, 0);

  const strangers = {
    UEXTERNAL: { team_id: "TELSEWHERE" }, USTRANGER: { is_stranger: true }, UCONNECT: { is_external: true },
    UDELETED: { deleted: true }, UBOTTED: { is_bot: true }, UGUEST: { is_restricted: true }, UREMOVED: {},
  };
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: orgId, email: placeholderEmail(teamId, "UREMOVED") });
  for (const [user, profile] of Object.entries(strangers)) {
    home.users.set(user, profile);
    assert.equal((await post(openedDm(user), { signedWith: secret })).status, 200);
  }
  assert.deepEqual(home.calls.map(([operation]) => operation), Object.keys(strangers).map(() => "users.info"));
  // Nothing is remembered about them, so a guest who becomes a full member is welcomed.
  assert.deepEqual(await homeWelcomes(connection.id), []);
  home.users.delete("UGUEST");
  await post(openedDm("UGUEST"), { signedWith: secret });
  assert.deepEqual(home.posts.map(({ channel }) => channel), ["DUGUEST"]);
});

test("Slack Messages tab welcome waits for a later open when Slack fails before accepting it", async (t) => {
  const connection = await connect();
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  t.mock.method(console, "warn", () => {});
  const home = slackHome(t);
  const events = captureProductEvents(t);
  for (const [operation, error] of [["users.info", "internal_error"], ["conversations.history", "ratelimited"], ["chat.postMessage", "internal_error"]]) {
    home.fail.set(operation!, error!);
    assert.equal((await post(openedDm("URETRY"), { signedWith: secret })).status, 200);
    assert.equal(home.calls.at(-1)?.[0], operation);
    assert.deepEqual(await homeWelcomes(connection.id), [], operation);
    home.fail.clear();
  }
  // Only the attempted send counts, not the failed checks.
  assert.equal(ownProperties(await events.next()).outcome, "failed");
  await events.none();
  assert.equal(home.posts.length, 0);
  await post(openedDm("URETRY"), { signedWith: secret });
  assert.deepEqual(home.posts.map(({ channel, text }) => [channel, text]), [["DURETRY", SLACK_DM_WELCOME.en.join("\n\n")]]);
  assert.deepEqual(await homeWelcomes(connection.id), ["URETRY"]);
});

test("Slack Messages tab welcome uses the member's language on Auto and names team tools only", async (t) => {
  const previousKey = process.env.OOMOL_PERSONAL_API_KEY;
  process.env.OOMOL_PERSONAL_API_KEY = "test-key";
  const connection = await connect();
  const personId = randomUUID();
  const memberId = randomUUID();
  const personEmail = `${personId}@example.test`;
  await db.insert(tables.user).values({ id: personId, name: "Member", email: personEmail, emailVerified: true, locale: "de" });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId: personId, role: "member" });
  const account = { organizationId: orgId, connectedByUserId: personId, providerConfigId: "pc", remoteProjectId: "proj", status: "active" as const };
  await db.insert(tables.connection).values([
    { ...account, provider: "shopify", accountLabel: "Team Store", connectedAccountId: "ca-home-shopify", remoteUserId: orgId },
    { ...account, provider: "gmail", accountLabel: "Private Mail", ownerMemberId: memberId, connectedAccountId: "ca-home-gmail", remoteUserId: memberId },
  ]);
  t.after(async () => {
    if (previousKey === undefined) delete process.env.OOMOL_PERSONAL_API_KEY;
    else process.env.OOMOL_PERSONAL_API_KEY = previousKey;
    await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, personId));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  // DMs can use team accounts even when they are off for channels.
  await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false }).where(eq(tables.slackConnection.id, connection.id));
  const home = slackHome(t);
  home.users.set("UGERMAN", { profile: { email: personEmail } });
  await post(openedDm("UGERMAN"), { signedWith: secret });
  const [start, more] = SLACK_DM_WELCOME.de;
  const text = home.posts[0]?.text ?? "";
  assert.ok(text.startsWith(start + "\n\n") && text.endsWith("\n\n" + more));
  assert.match(text, /Bereits verbunden und einsatzbereit: Shopify \(Team Store\) —/);
  assert.doesNotMatch(text, /Private Mail|Gmail/);
});

test("Slack reacts with :wave: when another member joins a public or private channel, skipping bots, retries, DMs and paused external rooms", async (t) => {
  const connection = await connect();
  t.after(async () => {
    await db.delete(tables.slackChannelPolicy).where(eq(tables.slackChannelPolicy.organizationId, orgId));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row));
  });

  const reactions: Record<string, string>[] = [];
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...items: unknown[]) => { warnings.push(items); });
  let reactionOutcome: { ok: boolean; error?: string } = { ok: true };
  let externalChannel = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    if (url.pathname === "/api/conversations.info") {
      return Response.json({ ok: true, channel: { id: fields.channel, is_channel: true, is_shared: externalChannel, is_ext_shared: externalChannel } });
    }
    if (url.pathname === "/api/reactions.add") {
      reactions.push(fields);
      return Response.json(reactionOutcome);
    }
    assert.fail(`Unexpected Slack API call: ${url.pathname}`);
  });

  const pending: Promise<unknown>[] = [];
  const reactArgs = {
    ...args,
    waitUntil: (promise: Promise<unknown>) => { pending.push(promise); },
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  const sendJoin = async (event: object, options: { signedWith?: string; retry?: number } = { signedWith: secret }) => {
    const response = await slackPostRoute.handler(
      slackRequest(eventBody({ type: "message", ...event }, { event_id: randomUUID() }), options),
      reactArgs,
    );
    await Promise.all(pending.splice(0));
    return response;
  };

  // Unit checks for payload parsing.
  assert.deepEqual(
    parseSlackChannelJoinMessage({ botUserId: "UBOT" }, { type: "event_callback", event: { type: "message", subtype: "channel_join", channel: "CPUB", ts: "1700.1", user: "U1" } }),
    { channel: "CPUB", ts: "1700.1" },
  );
  assert.equal(
    parseSlackChannelJoinMessage({ botUserId: "UBOT" }, { type: "event_callback", event: { type: "message", subtype: "channel_join", channel: "DDM", ts: "1700.1", user: "U1" } }),
    null,
  );

  // Public channel_join and private group_join both add :wave:, without starting thread follow or caching the system message.
  const pubTs = slackTs(Date.now(), 1);
  const privTs = slackTs(Date.now(), 2);
  assert.equal((await sendJoin({ subtype: "channel_join", channel: "CPUB", channel_type: "channel", user: "UJOIN1", ts: pubTs })).status, 200);
  assert.equal((await sendJoin({ subtype: "group_join", channel: "GPRIV", channel_type: "group", user: "UJOIN2", ts: privTs })).status, 200);
  assert.deepEqual(reactions, [
    { channel: "CPUB", timestamp: pubTs, name: SLACK_CHANNEL_JOIN_REACTION },
    { channel: "GPRIV", timestamp: privTs, name: SLACK_CHANNEL_JOIN_REACTION },
  ]);
  assert.equal(await followsSlackThread(connection, "CPUB", pubTs), false);
  assert.equal(await readSlackThreadCache(connection.id, "CPUB", pubTs), null);

  // Skipped cases: Waka itself, Slackbot, bots/apps, DMs, MPIMs, retries, and forged signatures.
  assert.equal((await sendJoin({ subtype: "channel_join", channel: "CPUB", channel_type: "channel", user: "UBOT", ts: slackTs(Date.now(), 3) })).status, 200);
  assert.equal((await sendJoin({ subtype: "channel_join", channel: "CPUB", channel_type: "channel", user: "USLACKBOT", ts: slackTs(Date.now(), 4) })).status, 200);
  assert.equal((await sendJoin({ subtype: "channel_join", channel: "CPUB", channel_type: "channel", user: "UOTHERBOT", bot_id: "B99", ts: slackTs(Date.now(), 5) })).status, 200);
  assert.equal((await sendJoin({ subtype: "channel_join", channel: "CPUB", channel_type: "channel", user: "UAPPBOT", app_id: "A99", ts: slackTs(Date.now(), 6) })).status, 200);
  assert.equal((await sendJoin({ subtype: "channel_join", channel: "DDM1", channel_type: "im", user: "UJOIN1", ts: slackTs(Date.now(), 7) })).status, 200);
  assert.equal((await sendJoin({ subtype: "group_join", channel: "GMPIM", channel_type: "mpim", user: "UJOIN1", ts: slackTs(Date.now(), 8) })).status, 200);
  assert.equal((await sendJoin({ subtype: "channel_join", channel: "CPUB", channel_type: "channel", user: "UJOIN1", ts: pubTs }, { signedWith: secret, retry: 1 })).status, 200);
  assert.equal((await sendJoin({ subtype: "channel_join", channel: "CPUB", channel_type: "channel", user: "UJOIN1", ts: slackTs(Date.now(), 9) }, { signedWith: "forged" })).status, 401);
  assert.equal(reactions.length, 2);

  // Paused external Slack Connect channels skip reactions; unpaused external and internal channels still react.
  const prevFlag = process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  try {
    await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
    externalChannel = true;
    assert.equal((await sendJoin({ subtype: "channel_join", channel: "CEXTPAUSED", channel_type: "channel", user: "UEXT", ts: slackTs(Date.now(), 10) })).status, 200);
    assert.equal(reactions.length, 2);

    externalChannel = false;
    const internalTs = slackTs(Date.now(), 11);
    assert.equal((await sendJoin({ subtype: "channel_join", channel: "CINTACTIVE", channel_type: "channel", user: "UJOIN3", ts: internalTs })).status, 200);
    assert.equal(reactions.length, 3);
    assert.deepEqual(reactions[2], { channel: "CINTACTIVE", timestamp: internalTs, name: "wave" });
  } finally {
    if (prevFlag === undefined) delete process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
    else process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = prevFlag;
    await db.update(tables.slackConnection).set({ allowExternalChannels: true }).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  }

  // already_reacted is treated as success with no warning; missing_scope warns and keeps the Slack connection intact.
  reactionOutcome = { ok: false, error: "already_reacted" };
  assert.equal(await reactToSlackMessage({ botToken }, "CPUB", pubTs), true);
  assert.equal(warnings.length, 0);

  reactionOutcome = { ok: false, error: "missing_scope" };
  assert.equal(await reactToSlackMessage({ botToken }, "CPUB", pubTs), false);
  assert.equal(warnings.length, 1);
  assert.equal(await resolveSlackBotToken({ teamId }), botToken);
});

test("Slack keeps following after 50 member replies push Setall's post out of the thread cache", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const now = Date.now();
  const greeting = slackTs(now - 90_000);
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, channel: "CBUSY", ts: greeting, message: { ts: greeting, text: "Hi", user: "UBOT", app_id: appId } }));
  // The greeting goes out through fetchSlack, which records it in the thread cache and as Waka's latest post.
  await slackWebhookContext.run({ connection: { ...connection, botToken } }, () => fetchSlack("https://slack.com/api/chat.postMessage", {
    method: "POST", headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ channel: "CBUSY", text: "Hi" }),
  }));
  for (let index = 1; index <= 51; index += 1) {
    await recordSlackInboundEvent(connection, { type: "event_callback", event: { type: "message", channel: "CBUSY", user: `U${index}`, text: `reply ${index}`, ts: slackTs(now - 60_000 + index * 100, index), thread_ts: greeting } });
    if (index === 49 || index === 50 || index === 51) assert.equal(await followsSlackThread(connection, "CBUSY", greeting), true, `after ${index} replies`);
  }
  // The cache now holds only the 50 newest replies; the record still has the greeting.
  const { readSlackThreadCache } = await import("./slack-thread-cache");
  const cached = await readSlackThreadCache(connection.id, "CBUSY", greeting);
  assert.equal(cached?.messages.some((message) => message.user === "UBOT"), false);
  assert.equal(await readWakaSlackPost(connection.id, "CBUSY", greeting), greeting);
  // Seven days after the greeting the thread is no longer followed.
  assert.equal(await followsSlackThread(connection, "CBUSY", greeting, slackTsMs(greeting) + SLACK_FOLLOW_MS + 1), false);
});

const slackTsMs = (ts: string) => Math.round(Number(ts) * 1_000);

test("Slack records Setall's latest delivered post per installation and thread, never moving it back", async (t) => {
  const connection = await connect();
  const other = await connect(otherOrg, "TOTHERFOLLOW", "AOTHER", "xoxb-other-follow");
  t.after(async () => { await db.delete(tables.slackConnection).where(inArray(tables.slackConnection.id, [connection.id, other.id])); });
  const now = Date.now();
  const root = slackTs(now - 3 * 86_400_000);
  const app = { id: connection.id, botUserId: "UBOT", appId };
  // Echoes: Waka's own message and file share count; a person, another app, an edit and a deletion do not.
  await recordWakaSlackEcho(app, { type: "event_callback", event: { type: "message", channel: "CREC", user: "UPERSON", ts: slackTs(now - 1_000), thread_ts: root } });
  await recordWakaSlackEcho(app, { type: "event_callback", event: { type: "message", subtype: "bot_message", channel: "CREC", bot_id: "BX", app_id: "AOTHER", ts: slackTs(now - 900), thread_ts: root } });
  await recordWakaSlackEcho(app, { type: "event_callback", event: { type: "message", subtype: "message_changed", channel: "CREC", message: { user: "UBOT", ts: root }, ts: slackTs(now - 800) } });
  await recordWakaSlackEcho(app, { type: "event_callback", event: { type: "message", subtype: "message_deleted", channel: "CREC", deleted_ts: root, ts: slackTs(now - 700) } });
  assert.equal(await readWakaSlackPost(connection.id, "CREC", root), null);
  const first = slackTs(now - 2 * 86_400_000);
  await recordWakaSlackEcho(app, { type: "event_callback", event: { type: "message", subtype: "file_share", channel: "CREC", user: "UBOT", ts: first, thread_ts: root } });
  assert.equal(await readWakaSlackPost(connection.id, "CREC", root), first);
  // Concurrent and out-of-order records keep the newest.
  const newest = slackTs(now - 60_000, 9);
  await Promise.all([
    recordWakaSlackPost(connection.id, "CREC", root, slackTs(now - 120_000, 1)),
    recordWakaSlackPost(connection.id, "CREC", root, newest),
    recordWakaSlackPost(connection.id, "CREC", root, slackTs(now - 86_400_000, 2)),
  ]);
  await recordWakaSlackEcho(app, { type: "event_callback", event: { type: "message", channel: "CREC", user: "UBOT", ts: first, thread_ts: root } });
  assert.equal(await readWakaSlackPost(connection.id, "CREC", root), newest);
  // Another thread, channel or installation has its own record.
  assert.equal(await readWakaSlackPost(connection.id, "CREC", slackTs(now - 3 * 86_400_000, 7)), null);
  assert.equal(await readWakaSlackPost(connection.id, "COTHER", root), null);
  assert.equal(await readWakaSlackPost(other.id, "CREC", root), null);
  // A hydrated thread whose cached Waka post predates the record still counts.
  const legacy = slackTs(now - 86_400_000, 3);
  await hydrateSlackThreadCache(connection.id, "CLEGACY", legacy, [{ ts: legacy, text: "old reply", user: "UBOT", app_id: appId }], true);
  assert.equal(await followsSlackThread(connection, "CLEGACY", legacy), true);
});

test("Slack records streamed replies and thread files as posts, but not message updates", async (t) => {
  const connection = await connect();
  t.after(async () => { await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id)).returning().then(([row]) => requireRow(row)); });
  const root = slackTs(Date.now() - 86_400_000);
  const streamed = slackTs(Date.now() - 5_000, 4);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const operation = String(input instanceof Request ? input.url : input).split("/api/")[1];
    if (operation === "chat.startStream") return Response.json({ ok: true, channel: "CSTREAM", ts: streamed });
    if (operation === "chat.update") return Response.json({ ok: true, channel: "CSTREAM", ts: slackTs(Date.now(), 8) });
    return Response.json({ ok: true, files: [{ id: "F1" }] });
  });
  const call = (operation: string, fields: Record<string, string>) => slackWebhookContext.run({ connection: { ...connection, botToken } }, () => fetchSlack(`https://slack.com/api/${operation}`, {
    method: "POST", headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields),
  }));
  await call("chat.update", { channel: "CSTREAM", ts: root, thread_ts: root, text: "edited" });
  assert.equal(await readWakaSlackPost(connection.id, "CSTREAM", root), null);
  await call("chat.startStream", { channel: "CSTREAM", thread_ts: root });
  assert.equal(await readWakaSlackPost(connection.id, "CSTREAM", root), streamed);
  const fileRoot = slackTs(Date.now() - 86_400_000, 5);
  await call("files.completeUploadExternal", { channel_id: "CSTREAM", thread_ts: fileRoot, files: "[]" });
  assert.ok(await readWakaSlackPost(connection.id, "CSTREAM", fileRoot));
});

test("Slack shares internal channel threads within an installation and isolates DMs and external users", () => {
  const alice = { memberId: "a" }, bob = { memberId: "b" };
  const connection = { id: "install" };
  for (const address of ["CROOM:1.1", "GGROUP:2.1"]) {
    const shared = slackSessionAddress(address, connection, alice);
    assert.equal(shared, JSON.stringify([address, "team", connection.id]));
    assert.equal(slackSessionAddress(address, connection, bob), shared);
    assert.notEqual(slackSessionAddress(address, { ...connection, id: "other" }, alice), shared);
    const external = (slackUserId: string) => slackSessionAddress(address, connection, { slackExternalSender: "true", slackUserId });
    assert.equal(external("UA"), JSON.stringify([address, "external", connection.id, "UA"]));
    assert.notEqual(external("UA"), external("UB"));
    assert.notEqual(external("UA"), shared);
    assert.throws(() => slackSessionAddress(address, connection, {}));
  }
  assert.equal(slackSessionAddress("DDM:3.1", connection, alice), JSON.stringify(["DDM:3.1", "a"]));
});

function slackStart(auth: NonNullable<MemberAuth["current"]>, turnId: string) {
  const deliveryId = randomUUID();
  const principal = { id: auth.principalId, type: auth.principalType, issuer: auth.issuer };
  return [
    { type: "delivery.admitted", data: { deliveryId, principal } },
    { type: "turn.started", data: { turnId, cause: { deliveryId } } },
  ];
}

test("signed Slack follow-ups can revise open requests without approving them or interrupting on assent or mentions", async t => {
  const connection = await connect();
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  const user = "UDETAIL";
  const colleague = "UCOLLEAGUE";
  const channel = "CDETAIL";
  const root = slackTs(Date.now() - 2_000);
  let ownerLookups = 0;
  const notices: { user: string; text: string }[] = [];
  t.mock.method(globalThis, "fetch", async (input: Request | string | URL, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1);
    const fields = new URLSearchParams(String(init?.body));
    if (operation === "users.list") { ownerLookups++; throw new Error("Slack unavailable"); }
    if (operation === "users.info") return Response.json({ ok: true, user: { id: fields.get("user"), team_id: teamId, is_restricted: false } });
    if (operation === "chat.postEphemeral") notices.push({ user: fields.get("user")!, text: fields.get("text")! });
    return Response.json({ ok: true, channel: { id: channel, is_channel: true }, messages: [] });
  });
  const { resolveSlackMember } = await import("./slack-member");
  await resolveSlackMember(colleague, teamId);
  const events: { type: string; data: object; scope?: { turnId: string } }[] = [];
  let sessionExists = false;
  type Options = { auth: NonNullable<MemberAuth["current"]>; turnPolicy?: unknown; state: { quiet?: boolean; wakaTypedText?: string } };
  const sends: (Options & { address: string; message: unknown })[] = [];
  const pending: Promise<unknown>[] = [];
  const routes = {
    resolveSession: async () => sessionExists ? { id: "waiting-session", async *stream() { yield* events; } } : undefined,
    from: (address: string) => ({
      respond: never, cancel: never,
      send: async (message: unknown, options: Options) => { sends.push({ ...options, address, message }); },
    }),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  let sequence = 1;
  async function deliver(text: string, mention = false, sender = user, ts = slackTs(Date.now(), ++sequence), retry?: number) {
    const start = sends.length;
    const body = eventBody({
      type: mention ? "app_mention" : "message", channel, channel_type: "channel", user: sender, text,
      ...(mention && !start ? { ts: root, action_token: "secret-search-token" } : { ts, thread_ts: root }),
    }, { event_id: randomUUID(), authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }] });
    assert.equal((await slackPostRoute.handler(slackRequest(body, { signedWith: secret, retry }), routes)).status, 200);
    await Promise.all(pending.splice(0));
    return sends.slice(start);
  }
  await deliver("<@UBOT> !fast Draft a report", true);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].auth.attributes.slackModelCommand, "fast");
  assert.equal(sends[0].auth.attributes.slackMessageTs, root);
  const cached = await db.query.chatStateCache.findFirst({ where: { cacheKey: [connection.id, channel, root, user].join(":") } });
  assert.ok(cached?.expiresAt);
  assert.doesNotMatch(JSON.stringify([sends, cached, await readSlackThreadCache(connection.id, channel, root)]), /secret-search-token/);
  assert.equal(await followsSlackThread(connection, channel, root), false);
  await deliver("No session");
  assert.equal(sends.length, 1, "a cached mention alone does not authorize delivery");
  sessionExists = true;
  await deliver("Start with sales");
  assert.equal(sends.length, 2, "the session can accept details before its first turn.started");
  events.push(...slackStart(sends[0].auth, "t1"));
  for (const mention of [true, false]) {
    const [detail] = await deliver("!deep Also include returns", mention, colleague);
    assert.equal(detail.address, sends[0].address);
    assert.equal(detail.auth.attributes.slackModelCommand, "deep");
    assert.ok(detail.auth.attributes.slackMessageTs && detail.auth.attributes.slackMessageTs !== root);
    assert.notEqual(detail.auth.principalId, sends[0].auth.principalId);
    assert.deepEqual(detail.turnPolicy, { mode: "steer", principal: "retain" });
    events.push(slackStart(detail.auth, "steer")[0]);
  }
  await deliver("Include returns");
  assert.equal(sends.length, 5);
  assert.equal(sends[4].auth.attributes.slackFollow, "true");
  assert.equal(sends[4].auth.attributes.slackMessageTs, undefined, "a followed message defers the reaction until a visible tool");
  assert.equal(sends[4].state.quiet, true);
  assert.equal(sends[4].state.wakaTypedText, undefined);
  events.push({ type: "interaction.opened", scope: { turnId: "t1" }, data: { interactionId: "early" } });
  for (const text of ["yes", "1", "Change the report"]) {
    for (const mention of [false, true]) assert.equal((await deliver(text, mention, colleague)).length, 0);
  }
  // The notice names who the thread waits for. It links the card only when that card is in this channel.
  const waiting = (card = "") => `I'm waiting for <@${user}> to finish a step here.${card} If yours can't wait, mention me in a new thread.`;
  assert.deepEqual(notices, Array(3).fill({ user: colleague, text: waiting() }));
  for (const [place, shown] of [[channel, true], ["DOWNER", false]] as const) {
    const url = `https://team.slack.test/archives/${place}/p1700`;
    await saveWaitingApproval({ orgId, userId, sessionId: "waiting-session", interactionId: "early", channel: "slack",
      title: "Pay the invoice", at: new Date().toISOString(), direct: false, room: null, url });
    await deliver("yes", true, colleague);
    assert.equal(notices.at(-1)!.text, waiting(shown ? ` <${url}|See it>` : ""));
    await settleWaitingApproval("waiting-session", "early", null);
  }
  const click = new URLSearchParams({ payload: JSON.stringify({
    type: "block_actions", api_app_id: appId, team: { id: teamId }, user: { id: colleague }, channel: { id: channel },
    container: { type: "message", channel_id: channel, message_ts: root, thread_ts: root },
    message: { ts: root, thread_ts: root },
    actions: [{ action_id: "eve_input:tool-approval:early:button:0", value: "approve", type: "button", action_ts: root }],
  }) }).toString();
  const request = slackRequest(click, { signedWith: secret, contentType: "application/x-www-form-urlencoded" });
  assert.equal((await slackPostRoute.handler(request, routes)).status, 200);
  await Promise.all(pending.splice(0));
  assert.deepEqual(notices.at(-1), { user: colleague, text: "Only the person who requested this can respond to an open request." });
  await deliver("Approve");
  assert.equal(sends.length, 5);
  await deliver("Make that a list");
  assert.equal(sends.length, 6, "a pending request can be revised before the first post");
  events.push({ type: "interaction.settled", data: { interactionId: "early" } });
  events.push({ type: "turn.settled", data: { turnId: "t1" } });
  await deliver("No active turn");
  assert.equal(sends.length, 6, "an old mention alone does not start following");
  await recordWakaSlackPost(connection.id, channel, root, slackTs(Date.now(), ++sequence));
  // Finished requests deep in the session history must not mask a live one.
  for (let i = 0; i < 500; i++) {
    const interactionId = String(i);
    events.push({ type: "interaction.opened", data: { interactionId } }, { type: "interaction.settled", data: { interactionId } });
  }
  events.push(...slackStart(sends[0].auth, "t2"));
  await deliver("For this week");
  assert.equal(sends.length, 7, "a running turn accepts a follow-up in a followed thread");
  const adapter = Reflect.get(slack, "adapter");
  const keep = ["1", "批准", "Stop", "<@UOTHER> check this", "<!here> look"];
  const steer = ["Make it shorter with bullet points", "cancel", "yes", "行，发吧"];
  const states = {
    approval: { wakaPromptOrder: ["approval"], wakaPendingApprovals: { approval: { kind: "approval" } } },
    budget: { wakaPromptOrder: ["budget"], wakaPendingApprovals: { budget: { kind: "budget" } } },
    question: { wakaPromptOrder: ["question"], wakaOpenOtherPrompts: ["question"] },
    "sign-in": { wakaSignIns: { pending: {} } },
  };
  for (const state of Object.values(states)) {
    const ctx = { state, session: { auth: { current: sends[0].auth } } };
    for (const colleague of sends.slice(2, 4)) {
      assert.equal(await adapter.deliver({ ...colleague, message: "yes", state: { wakaTypedText: "yes" } }, ctx), undefined);
    }
  }
  // Replay the actual wrapped deliveries against a card that opened after the session read.
  for (const text of [...keep, ...steer]) {
    const sent = await deliver(text);
    assert.equal(sent.length, 1, text);
    const [payload] = sent;
    assert.equal(payload.state.wakaTypedText, undefined);
    for (const [kind, state] of Object.entries(states)) {
      const result = await adapter.deliver(payload, { state });
      if (keep.includes(text)) assert.equal(result, undefined, kind + " " + text);
      else assert.deepEqual(result.message, payload.message, kind + " " + text);
    }
  }
  const follow = { auth: sends[4].auth };
  const ctx = { state: { ...states.approval, botUserId: "UBOT" } };
  for (const text of keep) {
    assert.equal(await adapter.deliver({ ...follow, message: [{ type: "text", text }] }, ctx), undefined);
  }
  const cancel = await adapter.deliver({ ...follow, message: "cancel", state: { wakaTypedText: "yes" } }, ctx);
  assert.equal(cancel.message, "cancel", "a follow-up never submits a typed answer");
  assert.equal(cancel.answers, undefined);
  for (const kind of Object.keys(states)) {
    events.push({ type: "interaction.opened", scope: { turnId: "t2" }, data: { interactionId: kind, request: { kind } } });
    for (const text of keep) assert.equal((await deliver(text)).length, 0, kind + " " + text);
    for (const text of steer) {
      const sent = await deliver(text);
      assert.equal(sent.length, 1, kind + " " + text);
      assert.equal(sent[0].auth.attributes.slackFollow, "true");
      assert.equal(sent[0].state.wakaTypedText, undefined);
    }
    events.push({ type: "interaction.settled", data: { interactionId: kind } });
  }
  assert.equal((await deliver("And last week")).length, 1);
  const creator = sends[0].auth;
  const memberId = String(creator.attributes.memberId);
  const owner = { app: "web" as const, organizationId: orgId, userId: creator.principalId, memberId,
    threadId: webConversationThreadId(memberId, "goal-" + randomUUID()) };
  const instruction = { title: "Orders", instruction: "Track deliveries" };
  const webGoal = await startGoal(owner, { ...instruction, plan: ["Count"], capMicros: BigInt(1000), visibility: "org" });
  const source = { kind: "slack_channel" as const, name: "Orders", slackTeamId: teamId, slackChannelId: channel };
  const match = { threadId: [root], user: [user] };
  const { sourceId, handlerId } = await createEventTrigger(owner, source, { ...instruction, goal: { id: webGoal.id, match } });
  const goalRuns = () => db.$count(tables.eventHandlerRun, eq(tables.eventHandlerRun.handlerId, handlerId));
  assert.equal(ownerLookups, 0);
  const unavailable = await deliver("Owner lookup failed");
  assert.equal(ownerLookups, 1);
  assert.equal(await goalRuns(), 0);
  await db.insert(tables.chatStateCache).values([{
    keyPrefix: SLACK_EVENT_ACCESS_CACHE_PREFIX, cacheKey: [orgId, teamId, memberId, channel].join(":"),
    value: JSON.stringify({ ok: true, value: { slackTeamId: teamId, slackChannelId: channel, name: "#orders" } }),
    expiresAt: new Date(Date.now() + 60_000),
  }, { keyPrefix: "event-source", cacheKey: sourceId, value: JSON.stringify(Array(240).fill(Date.now())) }]);
  const rejectedTs = slackTs(Date.now(), ++sequence);
  const full = await deliver("Queue full", false, user, rejectedTs);
  assert.equal(await goalRuns(), 0);
  assert.deepEqual({ unavailable: unavailable.length, full: full.length }, { unavailable: 1, full: 1 });
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, sourceId));
  assert.equal((await deliver("Queue full", false, user, rejectedTs, 1)).length, 1, "a retry without a receipt still follows");
  assert.equal(await goalRuns(), 0, "Slack retries never enqueue");
  const ts = slackTs(Date.now(), ++sequence);
  assert.equal((await deliver("52 items", false, user, ts)).length, 0, "the web goal handles the reply without a second turn");
  assert.equal(await goalRuns(), 1);
  assert.equal((await deliver("52 items", false, user, ts)).length, 0, "a duplicate has no new runs");
  assert.equal((await deliver("52 items", false, user, ts, 1)).length, 0, "a Slack retry stays silent");
  assert.equal(await goalRuns(), 1);
  assert.equal((await deliver("<@UBOT> Count them", true)).length, 1);
  assert.equal((await deliver("Other sender", false, colleague)).length, 1);
  for (const status of ["paused", "completed", "active"] as const) {
    await db.update(tables.reminder).set({ status }).where(eq(tables.reminder.id, webGoal.id));
    assert.equal((await deliver("More items")).length, status === "active" ? 0 : 1, status);
  }
  await db.update(tables.eventHandler).set({ status: "paused" }).where(eq(tables.eventHandler.id, handlerId));
  assert.equal((await deliver("Watch paused")).length, 1);
  await db.delete(tables.reminder).where(eq(tables.reminder.id, webGoal.id));
  const slackOwner = { app: "slack" as const, organizationId: orgId, userId: creator.principalId, memberId,
    teamId, threadId: channel + ":" + root };
  const goal = await startGoal(slackOwner, { title: "Weekly report", instruction: "Prepare a draft",
    plan: ["Read"], capMicros: BigInt(100) });
  await createEventTrigger(slackOwner, source, { ...instruction, goal: { id: goal.id, match } });
  const slackGoalTs = slackTs(Date.now(), ++sequence);
  assert.equal((await deliver("Slack goal update", false, user, slackGoalTs)).length, 1);
  assert.equal((await deliver("Slack goal update", false, user, slackGoalTs, 1)).length, 1, "Slack goal receipts do not suppress follow-up");
  const [question] = await deliver("How far along are we?", true, colleague);
  assert.equal(question.address, sends[0].address);
  assert.notEqual(question.auth.principalId, creator.principalId);
  assert.notDeepEqual(question.turnPolicy, { mode: "steer", principal: "retain" });
  await db.delete(tables.reminder).where(eq(tables.reminder.id, goal.id));
});

test("signed Slack mute stays quiet across late posts and keeps context until a member mentions Setall", async t => {
  const connection = await connect();
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId });
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  const channel = "CMUTE", user = "UMUTE", root = slackTs(Date.now() - 5_000);
  const reactions: Record<string, string>[] = [];
  let notices: string[][] = [];
  t.mock.method(globalThis, "fetch", async (input: Request | string | URL, init?: RequestInit) => {
    const op = String(input instanceof Request ? input.url : input).split("/").at(-1);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    if (op === "chat.postMessage" || op === "chat.postEphemeral") notices.push([op, fields.channel, fields.thread_ts, fields.text]);
    if (op === "users.info") return Response.json({ ok: true, user: { id: fields.user,
      team_id: fields.user === "UEXT" ? "TOTHER" : teamId, is_restricted: fields.user === "UGUEST" } });
    if (op === "reactions.add") {
      reactions.push(fields);
      return Response.json(reactions.length === 1 ? { ok: true } : { ok: false, error: "missing_scope" });
    }
    if (op === "conversations.info") return Response.json({ ok: true, channel: {
      id: fields.channel, is_channel: true, is_private: false, is_shared: fields.channel === "CPAUSED",
    } });
    return Response.json({ ok: true, messages: [], members: [] });
  });
  const pending: Promise<unknown>[] = [], sends: string[] = [];
  let sender: SessionAuthContext | undefined;
  const routes = {
    resolveSession: async () => ({ async *stream() {} }),
    from: () => ({ send: async (text: string, options: { auth: SessionAuthContext }) => { sends.push(text); sender = options.auth; } }),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  let seq = 0;
  const deliver = async (text: string, extra = {}, retry?: number) => {
    const ts = slackTs(Date.now(), ++seq);
    const body = eventBody({ type: "message", channel, channel_type: "channel", user, ts, thread_ts: root, text, ...extra },
      { event_id: randomUUID(), authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }] });
    assert.equal((await slackPostRoute.handler(slackRequest(body, { signedWith: secret, retry }), routes)).status, 200);
    await Promise.all(pending.splice(0));
    return ts;
  };
  await deliver("<@UBOT> Start", { type: "app_mention", ts: root, thread_ts: undefined });
  await recordWakaSlackPost(connection.id, channel, root);
  await recordWakaSlackPost(connection.id, "CPAUSED", root);
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.id, connection.id));
  const events = captureProductEvents(t);
  for (const extra of [{ user: "UEXT" }, { user: "UGUEST" }, { user: "UNOBODY" }, { bot_id: "B1" },
    { channel: "CPAUSED" }, { channel: "CUNRELATED" }, { channel: "DSELF", channel_type: "im" },
    { subtype: "message_changed", message: { text: "!mute" } }]) {
    await deliver("!mute", extra);
  }
  await deliver("!mute", {}, 1);
  assert.equal(reactions.length, 0);
  assert.deepEqual(notices.map(([op, where, thread, text]) => [op, where, thread, text.split(/[.:] /)[0]]), [
    ["chat.postEphemeral", "CPAUSED", root, "Setall is paused in external Slack Connect channels for this workspace"],
    ["chat.postMessage", "DSELF", root, "`!mute` works in channel threads"],
  ], "only a verified member's command that is meant for Setall gets an answer");
  notices = [];
  const mentionedEvent = { type: "app_mention" };
  await deliver("<@UBOT> !mute", { ...mentionedEvent, channel: "CUNRELATED" });
  await deliver("<@UBOT> !stop", { ...mentionedEvent, channel: "CUNRELATED" });
  await deliver("!stop");
  await deliver("!stop", { channel: "DSELF", channel_type: "im" });
  await deliver("<@UBOT> !mute", { ...mentionedEvent, thread_ts: undefined });
  // None of these is certainly for Waka, or it was answered already.
  await deliver("!stop", { channel: "CUNRELATED" });
  await deliver("!stop", { thread_ts: undefined });
  await deliver("<@UBOT> !stop");
  await deliver("<@UBOT> !stop", mentionedEvent, 1);
  await deliver("<@UBOT> !stop", { ...mentionedEvent, user: "UEXT" });
  await deliver("<@UBOT> !stop", { ...mentionedEvent, edited: {} });
  const idle = "There's no reply I can stop right now. Scheduled tasks and goals keep running. You can pause them in Setall, under Automations and Goals.";
  assert.deepEqual(notices, [
    ["chat.postEphemeral", "CUNRELATED", root, "I'm not following this thread. I only answer here when someone mentions me."],
    ["chat.postEphemeral", "CUNRELATED", root, idle],
    ["chat.postEphemeral", channel, root, idle],
    ["chat.postMessage", "DSELF", root, idle],
    ["chat.postEphemeral", channel, undefined, "Send `!mute` as a reply in the thread it's for."],
  ]);
  // What waits for credits is called off in its thread or, from the top of a private chat, in the whole chat. Only one's own.
  const mine = String(sender!.attributes.userId);
  const waits = async (thread: string, userId = mine) => {
    const sessionId = randomUUID();
    await saveStoppedRequest({ orgId, userId, sessionId, turnId: "turn", auth: sender!, audience: "public", url: null, channel: "slack", thread,
      requests: [{ turnId: "turn", title: "Report", text: "Report", digest: sessionId }] }, new AbortController().signal, 5_000);
    return () => readStoppedRequest(stoppedRequestKey(sessionId, userId));
  };
  t.after(() => clearStoppedRequests({ orgId }));
  const [here, elsewhere, theirs, dm] = [await waits(channel + ":" + root), await waits(channel + ":1.1"), await waits(channel + ":" + root, "colleague"), await waits("DSELF:1.1")];
  notices = [];
  // In the person's own language, like the notice that credits ran out.
  await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, mine));
  await deliver("!stop");
  await deliver("!stop", { channel: "DSELF", channel_type: "im", thread_ts: undefined });
  assert.deepEqual(notices.map(([op, where,, text]) => [op, where, text]), [
    ["chat.postEphemeral", channel, "好的，我不继续了。"], ["chat.postMessage", "DSELF", "好的，我不继续了。"],
  ]);
  assert.deepEqual(await Promise.all([here(), dm()]), [null, null]);
  assert.ok(await elsewhere());
  assert.ok(await theirs());
  assert.deepEqual([(await events.next()).event, (await events.next()).event], Array(2).fill("waka_credit_request_continued"));
  await deliver("Private discussion", { channel: "CUNRELATED" });
  assert.equal(await readSlackThreadCache(connection.id, "CUNRELATED", root), null);
  assert.ok(await followsSlackThread(connection, channel, root));
  await events.none();
  const ts = await deliver("  !MuTe  ");
  assert.deepEqual(reactions, [{ name: "mute", channel, timestamp: ts }]);
  const event = await events.next();
  assert.equal(event.event, "waka_slack_thread_control");
  assert.equal(event.properties.action, "mute");
  assert.doesNotMatch(JSON.stringify(event), /CMUTE|UMUTE|!mute/);
  await recordWakaSlackPost(connection.id, channel, root);
  await deliver("<@UBOT> !stop", { type: "app_mention" });
  await deliver("Side discussion");
  assert.equal(await followsSlackThread(connection, channel, root), false);
  assert.ok((await readSlackThreadCache(connection.id, channel, root))?.messages.some(m => m.text === "Side discussion"));
  assert.equal(sends.length, 1);
  await deliver("<@UBOT> What did we decide?", { type: "app_mention" });
  assert.equal((await events.next()).properties.action, "unmute");
  assert.ok(await followsSlackThread(connection, channel, root));
  await deliver("How do I use !mute here?");
  assert.equal(sends.length, 3);
  const mentioned = "<@UBOT> !mute";
  const duplicate = await deliver(mentioned);
  await deliver(mentioned, { type: "app_mention", ts: duplicate });
  assert.equal(reactions.length, 2);
  assert.equal(await followsSlackThread(connection, channel, root), false, "missing reaction scope leaves mute in place");
  assert.equal(sends.length, 3);
  const seats = await db.$count(tables.member, eq(tables.member.organizationId, orgId));
  await deliver("<@UBOT> hello", { type: "app_mention", channel: "CPAUSED", user: "UNEWCOMER" });
  assert.equal(notices.at(-1)![3], SLACK_REFUSAL.outside.en);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, orgId)), seats, "a refusal creates no member");
});

test("Slack text controls require a standalone command, a live human message and the right room", () => {
  const parse = (text: string, extra = {}) => slackTextControl({ type: "event_callback", event: {
    type: "message", channel: "CROOM", thread_ts: "1.0", ts: "2.0", user: "USER", text, ...extra,
  } }, "UBOT");
  for (const command of ["!mute", "!stop"]) {
    for (const text of [command + " please", "send " + command, "<@UOTHER> " + command, command + "!"]) {
      assert.equal(parse(text), undefined);
    }
    for (const extra of [{ bot_id: "B1" }, { app_id: "A1" }, { user: "UBOT" }, { edited: {} },
      { subtype: "message_changed", message: { text: command } }, { subtype: "bot_message" }, { thread_ts: undefined }]) {
      assert.equal(parse(command, extra), "ignore");
    }
  }
  // A command that is certainly for Waka gets an answer where it cannot work.
  const misplaced = (text: string, extra = {}) => {
    const control = parse(text, extra);
    return control && control !== "ignore" ? control.misplaced : control;
  };
  assert.equal(misplaced("!mute", { channel: "DDM" }), "chat");
  assert.equal(misplaced("!mute", { channel: "GGROUP", channel_type: "mpim" }), "ignore");
  assert.equal(misplaced("<@UBOT> !mute", { type: "app_mention", channel: "GGROUP", channel_type: "mpim" }), "chat");
  assert.equal(misplaced("<@UBOT> !stop", { type: "app_mention", thread_ts: undefined }), "channel");
  assert.equal(misplaced("<@UBOT> !stop", { thread_ts: undefined }), "ignore", "the other copy of a mention");
  assert.equal(misplaced("!stop"), undefined);
});

test("Slack agent session helpers parse stop events, format titles, and log errors without throwing", async (t) => {
  assert.deepEqual(
    parseAgentSessionStoppedEvent({
      type: "event_callback",
      event: { type: "agent_session_stopped", channel: "DAGENT", thread_ts: "1782234671.392669", user: "U123" },
    }),
    { channelId: "DAGENT", threadTs: "1782234671.392669", userId: "U123" },
  );
  assert.equal(
    parseAgentSessionStoppedEvent({ type: "event_callback", event: { type: "agent_session_stopped", channel: "C1", user: "U1" } }),
    null,
  );
  assert.equal(parseAgentSessionStoppedEvent({ type: "event_callback", event: { type: "message", channel: "C1", thread_ts: "1.1", user: "U1" } }), null);

  assert.equal(formatAgentSessionTitle("   \n\t  "), undefined);
  assert.equal(formatAgentSessionTitle("  Draft   Q4   review  "), "Draft Q4 review");
  assert.equal(formatAgentSessionTitle("QA146-报价｜算出十二乘以三十"), "QA146-报价 算出十二乘以三十");
  assert.equal(formatAgentSessionTitle("Topic | subtopic ¦ detail"), "Topic subtopic detail");
  const longTitle = formatAgentSessionTitle("a".repeat(120));
  assert.ok(longTitle && longTitle.length === 80 && longTitle.endsWith("…"));

  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...items: unknown[]) => { warnings.push(items); });

  const calls: [string, Record<string, unknown>][] = [];
  const okWithWarning = await setSlackAgentSessionStatus({
    request: async (operation, body) => {
      calls.push([operation, body]);
      return { ok: true, warning: "missing_agent_session_stopped_event_subscription" } as { ok: boolean; warning?: string };
    },
    channelId: "DAGENT",
    threadTs: "1782234671.392669",
    status: "processing",
    initiatorUserId: "U123",
    title: "Draft Q4 review",
  });
  assert.equal(okWithWarning, true);
  assert.deepEqual(calls, [[
    "agents.sessions.setStatus",
    {
      channel_id: "DAGENT",
      thread_ts: "1782234671.392669",
      status: "processing",
      initiator_user_id: "U123",
      title: "Draft Q4 review",
    },
  ]]);
  assert.equal(warnings.length, 1);

  // Non-processing transitions omit title/initiator_user_id and non-ok/thrown responses never throw.
  const activeBody: Record<string, unknown>[] = [];
  assert.equal(await setSlackAgentSessionStatus({
    request: async (_op, body) => { activeBody.push(body); return { ok: false, error: "not_authorized" }; },
    channelId: "DAGENT",
    threadTs: "1782234671.392669",
    status: "active",
    initiatorUserId: "U123",
    title: "ignored",
  }), false);
  assert.deepEqual(activeBody, [{ channel_id: "DAGENT", thread_ts: "1782234671.392669", status: "active" }]);

  assert.equal(await setSlackAgentSessionStatus({
    request: async () => { throw new Error("network down"); },
    channelId: "DAGENT",
    threadTs: "1782234671.392669",
    status: "suspended",
  }), false);
  assert.equal(warnings.length, 3);
});

test("Slack Stop targets another member’s exact interactive turn, skips retries and guests, and names the stopper", async (t) => {
  const connection = await connect();
  const token = slackContinuationToken({ channelId: "CSTOP", threadTs: "1700.1" });
  const attrs = { orgId, slackTeamId: teamId, slackThreadId: token, slackUserId: "UOTHER" };
  // Eve turn IDs are local to a session. Two members may both be on turn_0.
  const prior = await trackSlackReply({ attributes: attrs }, token, "earlier-session", "interactive");
  assert.ok(prior);
  const key = await trackSlackReply({ attributes: attrs }, token, "other-session", "interactive");
  assert.ok(key);
  await finishSlackAgentSessionTurn({ state: { wakaActiveTurnKey: prior }, request: never, channelId: "CSTOP", threadTs: "1700.1" });
  await trackSlackReply({ attributes: { ...attrs, scheduledSegmentId: "segment" } }, token, "task", "scheduled");
  assert.equal(await currentSlackReply(connection.id, "CSTOP:1700.2"), null);
  const posts: Record<string, string>[] = [];
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, userId));
  t.after(async () => {
    await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, userId));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
  });

  const statusCalls: Record<string, string>[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).replace("https://slack.com/api/", "");
    const raw = String(init?.body ?? "");
    const fields = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (operation === "users.info") {
      if (fields.user === "USTOPMEMBER" || fields.user === "UOTHER") {
        return Response.json({ ok: true, user: { id: fields.user, team_id: teamId, is_restricted: false, profile: { email } } });
      }
      if (fields.user === "USTOPGUEST") {
        return Response.json({ ok: true, user: { id: "USTOPGUEST", team_id: teamId, is_restricted: true, profile: { email: "guest@example.test" } } });
      }
      return Response.json({ ok: true, user: { id: fields.user, team_id: teamId, profile: { email: "newcomer@example.test" } } });
    }
    if (operation === "agents.sessions.setStatus") {
      statusCalls.push(fields);
      return Response.json({ ok: true });
    }
    if (operation === "chat.postMessage") {
      posts.push(fields);
      return Response.json({ ok: true });
    }
    assert.fail(`Unexpected Slack API call: ${operation}`);
  });

  const cancelledAddresses: string[] = [];
  let cancelFails = false;
  const pending: Promise<unknown>[] = [];
  const stopArgs = {
    ...args,
    attachSession: (address: string) => ({
      cancel: async ({ turnId }: { turnId: string }) => {
        assert.equal(turnId, "interactive");
        cancelledAddresses.push(address);
        if (cancelFails) throw new Error("cancel refused");
        // Eve can confirm long after Slack's request ends. Waiting for it here would lose the note.
        return { result: () => assert.fail("the Stop request must not wait for the cancellation receipt") };
      },
    }),
    waitUntil: (promise: Promise<unknown>) => { pending.push(promise); },
  } as unknown as RouteHandlerArgs<SlackChannelState>;

  const sendStop = async (event: object, options: { signedWith?: string; retry?: number } = { signedWith: secret }) => {
    const response = await slackPostRoute.handler(
      slackRequest(eventBody({ type: "agent_session_stopped", ...event }, { event_id: randomUUID() }), options),
      stopArgs,
    );
    await Promise.all(pending.splice(0));
    return response;
  };

  // The turn itself announces the stop when it settles.
  const settle = (turnKey: string | undefined, outcome: string, channelId = "CSTOP") => announceSlackStop({
    state: { wakaActiveTurnKey: turnKey }, outcome, turnKey: "session:turn", orgId, channelId, threadTs: "1700.1",
    request: async (operation, body) => {
      assert.equal(operation, "chat.postMessage");
      posts.push(body as Record<string, string>);
      return { ok: true };
    },
  });
  const track = (thread = token, session = "other-session", user = "UOTHER") => trackSlackReply(
    { attributes: { ...attrs, slackThreadId: thread, slackUserId: user } }, thread, session, "interactive");

  // Forged signature is rejected.
  assert.equal((await sendStop({ channel: "DSTOP", thread_ts: "1700.1", user: "USTOPMEMBER" }, { signedWith: "forged" })).status, 401);

  // A different thread must not cancel this reply.
  await sendStop({ channel: "CSTOP", thread_ts: "1700.2", user: "USTOPMEMBER" });
  assert.equal((await sendStop({ channel: "CSTOP", thread_ts: "1700.1", user: "USTOPMEMBER" })).status, 200);
  assert.deepEqual(cancelledAddresses, ["other-session"]);
  assert.equal(posts.length, 0, "a stop is not announced before the turn is cancelled");

  // A second click by someone else cancels again but does not change who stopped the turn.
  await sendStop({ channel: "CSTOP", thread_ts: "1700.1", user: "UOTHER" });
  assert.deepEqual(cancelledAddresses, ["other-session", "other-session"]);
  await settle(key, "cancelled");
  await settle(key, "cancelled");
  assert.deepEqual(posts, [{ channel: "CSTOP", thread_ts: "1700.1", text: "Stopped by <@USTOPMEMBER>" }]);
  assert.equal(await currentSlackReply(connection.id, token), null);

  // A turn that finished before the stop reached it is not announced as stopped.
  const finished = await track();
  await sendStop({ channel: "CSTOP", thread_ts: "1700.1", user: "USTOPMEMBER" });
  await settle(finished, "completed");
  assert.equal(posts.length, 1);

  // A stop that never reached Eve leaves no name behind for a later cancellation.
  const unreached = await track();
  cancelFails = true;
  await sendStop({ channel: "CSTOP", thread_ts: "1700.1", user: "USTOPMEMBER" });
  cancelFails = false;
  await settle(unreached, "cancelled");
  assert.equal(posts.length, 1);

  // The next turn in the thread starts clean, even while the stopped one is still settling.
  const stoppedTurn = await track();
  await sendStop({ channel: "CSTOP", thread_ts: "1700.1", user: "USTOPMEMBER" });
  const nextTurn = await track(token, "next-session");
  await settle(nextTurn, "cancelled");
  assert.equal(posts.length, 1);
  await settle(stoppedTurn, "cancelled");
  assert.equal(posts.length, 2);
  assert.equal(statusCalls.length, 0);
  const textKey = await track();

  // In a DM, even if the turn already finished, reset status to active so the stop button clears.
  assert.equal((await sendStop({ channel: "DSTOP", thread_ts: "1700.2", user: "USTOPMEMBER" })).status, 200);
  assert.equal(statusCalls.length, 1);
  assert.deepEqual(statusCalls[0], { channel_id: "DSTOP", thread_ts: "1700.2", status: "active" });

  // Slack retries are skipped cleanly.
  const countBeforeRetry = cancelledAddresses.length;
  assert.equal((await sendStop({ channel: "DSTOP", thread_ts: "1700.2", user: "USTOPMEMBER" }, { signedWith: secret, retry: 1 })).status, 200);
  assert.equal(cancelledAddresses.length, countBeforeRetry);

  // Guests and non-members never create a membership and never trigger cancel or Slack API calls.
  const memberCountBefore = await db.$count(tables.member, eq(tables.member.organizationId, orgId));
  assert.equal((await sendStop({ channel: "CSTOP", thread_ts: "1700.1", user: "USTOPGUEST" })).status, 200);
  assert.equal((await sendStop({ channel: "CSTOP", thread_ts: "1700.1", user: "UNEWCOMER" })).status, 200);
  assert.equal(cancelledAddresses.length, countBeforeRetry);
  assert.equal(statusCalls.length, 1);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, orgId)), memberCountBefore);
  assert.equal(posts.length, 2);
  const textStop = { type: "message", channel: "CSTOP", thread_ts: "1700.1", user: "USTOPMEMBER", ts: "1700.3", text: "  !StOp " };
  await sendStop(textStop, { signedWith: secret, retry: 1 });
  for (const extra of [{ user: "USTOPGUEST" }, { user: "UNEWCOMER" }, { bot_id: "B1" }, { edited: {} }]) {
    await sendStop({ ...textStop, ...extra });
  }
  assert.equal(cancelledAddresses.length, countBeforeRetry);
  await sendStop(textStop);
  const mentioned = { ...textStop, text: "<@UBOT|Setall> !stop", ts: "1700.4" };
  await sendStop(mentioned);
  await sendStop({ ...mentioned, type: "app_mention" });
  assert.deepEqual(cancelledAddresses.slice(countBeforeRetry), ["other-session", "other-session"]);
  await settle(textKey, "cancelled");
  assert.equal(posts.length, 3);
  assert.equal(posts.at(-1)?.text, "Stopped by <@USTOPMEMBER>");
  const dm = { ...textStop, channel: "DSTOP", channel_type: "im" };
  const dmToken = "DSTOP:1700.1";
  const dmKey = await trackSlackReply({ attributes: { ...attrs, slackThreadId: dmToken, slackUserId: dm.user } }, dmToken, "dm-session", "interactive");
  await sendStop({ ...dm, user: "UOTHER" });
  assert.equal(posts.length, 3);
  await sendStop({ ...dm, text: "<@UBOT> !STOP" });
  await sendStop({ ...dm, type: "app_mention", text: "<@UBOT> !STOP" });
  await sendStop({ ...dm, thread_ts: undefined, ts: "1700.5" });
  assert.deepEqual(cancelledAddresses.slice(-2), ["dm-session", "dm-session"]);
  await settle(dmKey, "cancelled", dm.channel);
  assert.equal(posts.length, 4);
  assert.equal(posts.at(-1)?.channel, dm.channel);
  await sendStop(dm);
  assert.equal(posts.length, 5);
  assert.match(posts.at(-1)!.text!, /^There's no reply I can stop right now\. Scheduled tasks and goals keep running\./, "an idle command gets an answer");
  assert.equal(await currentSlackReply(connection.id, token), null);
  await sendStop({ channel: "DSTOP", thread_ts: "1700.1", user: "USTOPMEMBER" });
  await sendStop(textStop);
  assert.equal(posts.length, 5, "a stale Stop button and a command in a thread without Setall stay quiet");
});

test("Slack agent session lifecycle transitions processing -> suspended -> processing -> active and skips follow/scheduled turns", async (t) => {
  const requests: [string, Record<string, unknown>][] = [];
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...items: unknown[]) => { warnings.push(items); });
  const request = async (op: string, body: Record<string, unknown>) => {
    requests.push([op, body]);
    return { ok: true };
  };
  const baseAuth = { attributes: { orgId, userId, memberId: "m1", slackUserId: "U1" } };

  // Standard DM turn: processing (with title on opening turn) -> suspended -> processing -> active.
  const dmState: SlackAgentSessionState = {
    channelId: "DDM1",
    threadTs: "1700.10",
    triggeringUserId: "U1",
    wakaTypedText: "Summarize Q4 metrics",
    wakaIsDm: true,
  };
  assert.equal(await startSlackAgentSessionTurn({ auth: baseAuth, state: dmState, request, channelId: "DDM1", threadTs: "1700.10" }), true);
  assert.equal(await suspendSlackAgentSession({ auth: baseAuth, state: dmState, request, channelId: "DDM1", threadTs: "1700.10" }), true);
  assert.equal(await resumeSlackAgentSession({ auth: baseAuth, state: dmState, request, channelId: "DDM1", threadTs: "1700.10", requireActive: true }), true);
  assert.equal(await finishSlackAgentSessionTurn({ state: dmState, request, channelId: "DDM1", threadTs: "1700.10" }), true);
  // Second finish is a no-op once inactive.
  assert.equal(await finishSlackAgentSessionTurn({ state: dmState, request, channelId: "DDM1", threadTs: "1700.10" }), false);

  // Follow-up DM turn omits title because the session is already titled.
  dmState.wakaTypedText = "Second prompt";
  assert.equal(await startSlackAgentSessionTurn({ auth: baseAuth, state: dmState, request, channelId: "DDM1", threadTs: "1700.10" }), true);
  assert.equal(await finishSlackAgentSessionTurn({ state: dmState, request, channelId: "DDM1", threadTs: "1700.10" }), true);

  assert.deepEqual(requests, [
    ["agents.sessions.setStatus", { channel_id: "DDM1", thread_ts: "1700.10", status: "processing", initiator_user_id: "U1", title: "Summarize Q4 metrics" }],
    ["agents.sessions.rename", { channel_id: "DDM1", thread_ts: "1700.10", title: "Summarize Q4 metrics" }],
    ["agents.sessions.setStatus", { channel_id: "DDM1", thread_ts: "1700.10", status: "suspended" }],
    ["agents.sessions.setStatus", { channel_id: "DDM1", thread_ts: "1700.10", status: "processing" }],
    ["agents.sessions.setStatus", { channel_id: "DDM1", thread_ts: "1700.10", status: "active" }],
    ["agents.sessions.setStatus", { channel_id: "DDM1", thread_ts: "1700.10", status: "processing", initiator_user_id: "U1" }],
    ["agents.sessions.setStatus", { channel_id: "DDM1", thread_ts: "1700.10", status: "active" }],
  ]);
  assert.equal(dmState.wakaAgentSessionTitled, true);
  assert.equal(dmState.wakaAgentSessionActive, false);

  // Channel @mention never sets a DM session title.
  requests.length = 0;
  const channelState: SlackAgentSessionState = { channelId: "C1", threadTs: "1700.20", wakaTypedText: "Review PR", wakaIsDm: false };
  assert.equal(await startSlackAgentSessionTurn({ auth: baseAuth, state: channelState, request, channelId: "C1", threadTs: "1700.20" }), true);
  assert.deepEqual(requests, [
    ["agents.sessions.setStatus", { channel_id: "C1", thread_ts: "1700.20", status: "processing", initiator_user_id: "U1" }],
  ]);

  // Quiet follow turn and scheduled turn do not touch agents.sessions.setStatus.
  requests.length = 0;
  const quietFollowState: SlackAgentSessionState = { channelId: "C1", threadTs: "1700.40", wakaIsDm: false };
  const quietAuth = { attributes: { ...baseAuth.attributes, slackFollow: "true" } };
  assert.equal(await startSlackAgentSessionTurn({ auth: quietAuth, state: quietFollowState, request, channelId: "C1", threadTs: "1700.40" }), false);
  assert.equal(await finishSlackAgentSessionTurn({ state: quietFollowState, request, channelId: "C1", threadTs: "1700.40" }), false);

  const scheduledState: SlackAgentSessionState = { channelId: "DDM1", threadTs: "1700.50", wakaIsDm: true };
  const scheduledAuth = { attributes: { ...baseAuth.attributes, scheduledSegmentId: "seg-1" } };
  assert.equal(await startSlackAgentSessionTurn({ auth: scheduledAuth, state: scheduledState, request, channelId: "DDM1", threadTs: "1700.50" }), false);
  assert.equal(await suspendSlackAgentSession({ auth: scheduledAuth, state: scheduledState, request, channelId: "DDM1", threadTs: "1700.50" }), false);
  assert.equal(await resumeSlackAgentSession({ auth: scheduledAuth, state: scheduledState, request, channelId: "DDM1", threadTs: "1700.50" }), false);
  assert.equal(requests.length, 0);

  // Fallback: Slack returning not_authorized logs warning, caches unsupported, skips rename and finish.
  const failingOps: string[] = [];
  const failingState: SlackAgentSessionState = { channelId: "DDM3", threadTs: "1700.60", wakaTypedText: "Hello", wakaIsDm: true };
  const failingRequest = async (op: string) => {
    failingOps.push(op);
    return { ok: false, error: "not_authorized" };
  };
  assert.equal(await startSlackAgentSessionTurn({ auth: baseAuth, state: failingState, request: failingRequest, channelId: "DDM3", threadTs: "1700.60" }), false);
  assert.equal(failingState.agentSessionStatus?.status, "unsupported");
  assert.equal(await finishSlackAgentSessionTurn({ state: failingState, request: failingRequest, channelId: "DDM3", threadTs: "1700.60" }), false);
  assert.deepEqual(failingOps, ["agents.sessions.setStatus"]);
  assert.equal(warnings.length, 1);

  // Transient error does not permanently mark unsupported; finish still attempts reset to active.
  const transientOps: string[] = [];
  const transientState: SlackAgentSessionState = { channelId: "DDM3B", threadTs: "1700.61", wakaTypedText: "Hello", wakaIsDm: true };
  const transientRequest = async (op: string) => {
    transientOps.push(op);
    return { ok: false, error: "internal_error" };
  };
  assert.equal(await startSlackAgentSessionTurn({ auth: baseAuth, state: transientState, request: transientRequest, channelId: "DDM3B", threadTs: "1700.61" }), false);
  assert.equal(transientState.agentSessionStatus?.status, "failed");
  assert.equal(await finishSlackAgentSessionTurn({ state: transientState, request: transientRequest, channelId: "DDM3B", threadTs: "1700.61" }), false);
  assert.deepEqual(transientOps, ["agents.sessions.setStatus", "agents.sessions.setStatus"]);
  assert.equal(warnings.length, 3);

  // Rename failure is logged best-effort without failing startSlackAgentSessionTurn; invalid_name stays quiet at debug level.
  const renameFailState: SlackAgentSessionState = { channelId: "DDM4", threadTs: "1700.70", wakaTypedText: "Plan Q1", wakaIsDm: true };
  const renameFailRequest = async (op: string) => (op === "agents.sessions.rename" ? { ok: false, error: "session_not_found" } : { ok: true });
  assert.equal(await startSlackAgentSessionTurn({ auth: baseAuth, state: renameFailState, request: renameFailRequest, channelId: "DDM4", threadTs: "1700.70" }), true);
  assert.equal(warnings.length, 4);

  const invalidNameState: SlackAgentSessionState = { channelId: "DDM5", threadTs: "1700.80", wakaTypedText: "Title", wakaIsDm: true };
  const invalidNameRequest = async (op: string) => (op === "agents.sessions.rename" ? { ok: false, error: "invalid_name" } : { ok: true });
  assert.equal(await startSlackAgentSessionTurn({ auth: baseAuth, state: invalidNameState, request: invalidNameRequest, channelId: "DDM5", threadTs: "1700.80" }), true);
  assert.equal(warnings.length, 4);
});

test("Slack budget clicks preserve direct and routed action IDs for native settlement", () => {
  for (const actionId of [...["", "code:CLOCAL:"].map(prefix => "eve_input:" + prefix + "tool-approval:lookup:button:0"),
    ...["DLOCAL:1700.1", "CLOCAL:1700.2"].flatMap(thread => [slackButtonIds(thread, "lookup")[0], slackButtonIds(thread, "lookup", JSON.stringify([thread, "team", "connection"]))[0]])]) {
    const action = { action_id: "waka_budget:2000000:" + actionId, value: "approve" };
    assert.deepEqual(slackBudgetSelection(action), {
      actionId, attributes: { budgetInteraction: "lookup", budgetMicros: "2000000" },
    });
    assert.equal(slackBudgetSelection({ ...action, value: "deny" }), null);
    assert.equal(slackBudgetSelection({ ...action, action_id: actionId }), null);
  }
});

test("a signed creator click reaches a goal in the original DM thread after a cold start", async t => {
  const f = await slackWorkspace(t);
  const { session, channel: { metadata: { teamId, threadTs, channelId } } } = f.makeContext("DCREATOR");
  const owner = session.auth.current;
  const wake = { ...owner, issuer: goalWakeIssuerPrefix(owner.attributes) + "wake" };
  const pending: Promise<unknown>[] = [];
  const received: unknown[] = [];
  const routes = {
    from: (address: string) => ({
      respond: async (answers: unknown) => {
        received.push({ address, answers });
        return { result: async () => ({ outcome: "completed" }) };
      },
      send: never, cancel: never,
    }),
    resolveSession: async () => ({ async *stream() {
      yield* slackStart(wake, "t1");
      yield { type: "interaction.opened", scope: { turnId: "t1" }, data: { interactionId: "send" } };
    } }),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  const body = new URLSearchParams({ payload: JSON.stringify({
    type: "block_actions", api_app_id: "AAPP", team: { id: teamId }, user: { id: "USENDER" }, channel: { id: channelId },
    container: { type: "message", channel_id: channelId, message_ts: "1800.1", thread_ts: threadTs },
    message: { ts: "1800.1", thread_ts: threadTs, blocks: [] },
    actions: [{ type: "button", action_id: "eve_input:tool-approval:send:button:0", value: "approve", action_ts: "1800.2" }],
  }) }).toString();
  const request = slackRequest(body, { signedWith: secret, contentType: "application/x-www-form-urlencoded" });
  assert.equal((await slackPostRoute.handler(request, routes)).status, 200);
  await Promise.all(pending);
  assert.deepEqual(received, [{ address: JSON.stringify([channelId + ":" + threadTs, f.memberId]),
    answers: [{ interactionId: "send", optionId: "approve" }] }]);
});

test("signed Slack DM approvals, denials, budgets and batch selections answer the member's original channel thread", async t => {
  const { orgId, memberId, userId, room, makeContext } = await slackWorkspace(t);
  room.external = true;
  const { teamId } = makeContext("CEXT").channel.metadata;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  const thread = "CEXT:1700.000100";
  const connection = await db.query.slackConnection.findFirst({ where: { slackTeamId: teamId } });
  assert.ok(connection);
  const owner = makeContext("CEXT").session.auth.current;
  owner.issuer = `slack:${connection.id}:${memberId}:USENDER`;
  const pending: Promise<unknown>[] = [];
  const deliveries: unknown[] = [];
  const routes = {
    from: (address: string) => ({
      respond: async (answers: unknown, { auth }: { auth: NonNullable<MemberAuth["current"]> }) => {
        deliveries.push({ address, answers, attributes: auth.attributes });
        return { result: async () => ({ outcome: "completed" }) };
      },
      send: never, cancel: never,
    }),
    resolveSession: async () => ({ async *stream() {
      yield* slackStart(owner, "t1");
      for (const interactionId of ["single", "budget", "batch"]) {
        yield { type: "interaction.opened", scope: { turnId: "t1" }, data: { interactionId } };
      }
    } }),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  const address = JSON.stringify([thread, "team", connection.id]);
  for (const [form, carried] of [["tok", address], ["route", undefined]] as const) for (const [id, value, extra] of [
    ["single", "approve", {}], ["single", "deny", {}],
    ["budget", "approve", { budgetInteraction: "budget", budgetMicros: "2000000" }],
    ["batch", "approve", { batchInteraction: "batch", batchSelection: "2" }],
  ] as const) {
    const button = slackButtonIds(thread, id, carried)[value === "deny" ? 1 : 0];
    assert.ok(button.startsWith(`eve_input:${form}:${thread}:`), button);
    const actionId = (id === "budget" ? "waka_budget:2000000:" : "") + button;
    const group = "waka_batch:batch:0";
    const body = new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", api_app_id: "AAPP", team: { id: teamId }, user: { id: "USENDER" }, channel: { id: "DDM" },
      container: { type: "message", channel_id: "DDM", message_ts: "1800.1" },
      message: { ts: "1800.1", blocks: id === "batch" ? [{ type: "container", child_blocks: [{ block_id: group }] }] : [] },
      state: { values: { [group]: { waka_batch_pick: { selected_options: [{ value: "2" }] } } } },
      actions: [{ type: "button", action_id: actionId, value, action_ts: "1800.2" }],
    }) }).toString();
    const request = slackRequest(body, { signedWith: secret, contentType: "application/x-www-form-urlencoded" });
    assert.equal((await slackPostRoute.handler(request, routes)).status, 200);
    await Promise.all(pending.splice(0));
    assert.deepEqual(deliveries.splice(0), [{
      address, answers: [{ interactionId: id, optionId: value }],
      attributes: { orgId, userId, memberId, slackTeamId: teamId, slackUserId: "USENDER", slackThreadId: thread, ...extra },
    }]);
  }
});

test("a signed View all press opens the pending input to its requester only, and never answers the request", async t => {
  const colleagueId = randomUUID();
  const colleagueEmail = colleagueId + "@example.test";
  const f = await slackWorkspace(t, { UCOLLEAGUE: colleagueEmail });
  await db.insert(tables.user).values({ id: colleagueId, name: "Colleague", email: colleagueEmail, emailVerified: true });
  t.after(() => dropTestUsers([colleagueId]));
  await makeTestMember(f.orgId, colleagueId);
  const { teamId } = f.makeContext("CROOM").channel.metadata;
  const connection = await db.query.slackConnection.findFirst({ where: { slackTeamId: teamId } });
  assert.ok(connection);
  const thread = "CROOM:1700.000100";
  const owner = f.makeContext("CROOM").session.auth.current;
  owner.issuer = `slack:${connection.id}:${f.memberId}:USENDER`;

  type View = { title: { text: string }; submit?: object; close: { text: string }; blocks: { text: { text: string } }[] };
  const calls: { operation: string; view?: View; viewId?: string | null; user?: string | null; text?: string | null; channel?: string | null }[] = [];
  let openError: string | undefined;
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1)!;
    if (!/^(?:views\.\w+|chat\.postEphemeral)$/.test(operation)) return fetch(input, init);
    const body = new URLSearchParams(String(init?.body));
    calls.push({ operation, ...(body.has("view") && { view: JSON.parse(body.get("view")!) as View }), viewId: body.get("view_id"),
      user: body.get("user"), text: body.get("text"), channel: body.get("channel") });
    return Response.json(openError && operation === "views.open" ? { ok: false, error: openError } : { ok: true, view: { id: "V1" } });
  });

  const values = Array.from({ length: 120 }, (_, i) => [`Day ${i + 1}`, `Winter ${i + 1}`]);
  const call = (interactionId: string, input: object) => [
    { type: "call.requested", scope: { turnId: "t1" }, data: { callId: "call-" + interactionId, input } },
    { type: "interaction.opened", scope: { turnId: "t1" }, data: { interactionId, subject: { callId: "call-" + interactionId } } },
  ];
  const events: object[] = [...slackStart(owner, "t1"),
    ...call("rows", { actionId: "sheets.values.append", input: { range: "Budget!A1:B120", values } }),
    ...call("batch", { service: "gmail", items: [1, 2].map(i => ({ actionId: "gmail.send", input: { to: `a${i}@example.test`, body: "Hello ".repeat(900) } })) }),
    { type: "interaction.opened", scope: { turnId: "t1" }, data: { interactionId: "empty", subject: { callId: "unknown" } } },
  ];
  let slow = 0;
  const addresses: string[] = [];
  const routes = (pending: Promise<unknown>[]) => ({
    from: () => ({ respond: never, send: never, cancel: never }),
    resolveSession: async (address: string) => {
      addresses.push(address);
      return { async *stream() { if (slow) await new Promise(resolve => setTimeout(resolve, slow)); yield* events; } };
    },
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  }) as unknown as RouteHandlerArgs<SlackChannelState>;
  const address = JSON.stringify([thread, "team", connection.id]);
  async function press(id: string, { user = "USENDER", locale = "en", button = `eve_input:tool-approval:${id}:button:1`, dm = false, app = "AAPP" } = {}) {
    calls.length = 0;
    const channel = dm ? "DDM" : "CROOM";
    const payload = { type: "block_actions", api_app_id: app, trigger_id: "trigger", team: { id: teamId }, user: { id: user }, channel: { id: channel },
      container: { type: "message", channel_id: channel, message_ts: "1800.1", ...(!dm && { thread_ts: "1700.000100" }) },
      message: { ts: "1800.1", ...(!dm && { thread_ts: "1700.000100" }), blocks: [] },
      actions: [{ type: "button", action_id: "waka_view:" + button, value: locale, action_ts: "1800.2" }] };
    const pending: Promise<unknown>[] = [];
    const request = slackRequest(new URLSearchParams({ payload: JSON.stringify(payload) }).toString(), { signedWith: secret, contentType: "application/x-www-form-urlencoded" });
    assert.equal((await slackPostRoute.handler(request, routes(pending))).status, 200);
    await Promise.all(pending);
    return { calls: [...calls] };
  }
  const lines = (view?: View) => view!.blocks.map(block => block.text.text).join("\n");
  const note = "Only the person who requested this can respond to an open request.";

  for (const button of [undefined, slackButtonIds(thread, "rows", address)[1], slackButtonIds(thread, "rows")[1]]) for (const [locale, title, close] of [["en", "Full content", "Close"], ["zh", "完整内容", "关闭"],
    ["pt-BR", "Conteúdo completo", "Fechar"], ["de", "Vollständiger Inhalt", "Schließen"]] as const) {
    const { calls: [opened, ...rest] } = await press("rows", { locale, button, dm: !!button });
    assert.equal(opened?.operation, "views.open");
    assert.deepEqual([opened.view!.title.text, opened.view!.close.text, opened.view!.submit], [title, close, undefined]);
    assert.match(lines(opened.view), /^range: Budget!A1:B120\nvalues:\n {2}1\. Day 1 \| Winter 1\n/);
    assert.match(lines(opened.view), /\n {2}120\. Day 120 \| Winter 120$/);
    assert.equal(rest.length, 0);
    assert.equal(addresses.at(-1), address, "a card in a direct message reads the channel's session");
  }
  const { calls: [batch] } = await press("batch");
  assert.match(lines(batch!.view), /^1\.\n {2}to: a1@example\.test\n {2}body: Hello [^]*\n2\.\n {2}to: a2@example\.test\n/);

  for (const [id, user] of [["rows", "UCOLLEAGUE"], ["gone", "USENDER"]] as const) {
    assert.deepEqual((await press(id, { user })).calls.map(({ operation, user, text }) => ({ operation, user, text })),
      [{ operation: "chat.postEphemeral", user, text: note }]);
  }
  assert.deepEqual((await press("rows", { user: "USTRANGER" })).calls, [], "someone without an account sees nothing");
  const reads = addresses.length;
  assert.deepEqual((await press("rows", { app: "AOTHER" })).calls, []);
  assert.equal(addresses.length, reads, "a press from another connection reads no session");
  const warnings = t.mock.method(console, "warn", () => {});
  assert.deepEqual((await press("empty", { locale: "de" })).calls.map(call => call.text), ["Der vollständige Inhalt konnte nicht geöffnet werden. Versuchen Sie es erneut."]);
  openError = "expired_trigger_id";
  assert.deepEqual((await press("rows")).calls.map(call => call.operation), ["views.open", "chat.postEphemeral"]);
  openError = undefined;
  assert.equal(warnings.mock.callCount(), 2);

  slow = 1_200;
  const [loaded, refused, failed] = [await press("rows"), await press("rows", { user: "UCOLLEAGUE" }), await press("empty")];
  for (const { calls } of [loaded, refused, failed]) {
    const views = calls.filter(call => call.view);
    assert.deepEqual(views.map(({ operation, viewId }) => [operation, viewId]), [["views.open", null], ["views.update", "V1"]]);
    assert.equal(lines(views[0]!.view), "Loading…");
  }
  assert.match(lines(loaded.calls.at(-1)!.view), /120\. Day 120/);
  assert.equal(lines(refused.calls.at(-1)!.view), note);
  assert.equal(lines(failed.calls.at(-1)!.view), "The full content could not be opened. Try again.");

  slow = 0;
  events.push({ type: "interaction.settled", data: { interactionId: "rows" } });
  assert.deepEqual((await press("rows")).calls.map(call => call.text), [note], "an answered request opens nothing");
  assert.equal((await press("batch")).calls[0]?.operation, "views.open");
  events.push({ type: "turn.settled", data: { turnId: "t1" } });
  assert.deepEqual((await press("batch")).calls.map(call => call.text), [note], "a withdrawn request opens nothing");
});

test("Slack help is exact, localized and links to this installation", () => {
  for (const text of ["@Setall help", "@Waka help", " help ", "HELP", " <@UBOT>   hElP  ", "<@UBOT|Waka> help", "<@UBOT|Setall> help"]) assert.ok(isSlackHelp(text, "UBOT"));
  for (const text of ["@SetallBot help", "help me", "help!", "<@UOTHER> help", "<@UBOT> hello"]) assert.equal(isSlackHelp(text, "UBOT"), false);
  for (const locale of ["zh", "en", "de", "pt-BR"] as const) {
    const text = slackHelp(locale, "UHELP", "https://waka.example.test/");
    assert.ok(text.includes("<@UHELP>"));
    for (const path of ["/connector", "/docs/channel-slack", "/privacy", "/support"]) {
      assert.ok(text.includes("https://waka.example.test" + path));
    }
    assert.match(SLACK_GREETING[locale], /`help`/);
    assert.match(text, /!mute/);
    assert.match(text, /!stop/);
  }
});

test("signed Slack mentions name thread participants, limit channel context to roots and tolerate lookup failures", async t => {
  const connection = await connect();
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  const channel = "CHISTORY";
  const user = "UASK";
  const root = slackTs(Date.now() - 5_000);
  const reads: Record<string, string>[] = [];
  let room = "internal";
  let profileReads = 0;
  let limitedReads = 0;
  let dmReads = 0;
  const helpPosts: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Request | string | URL, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    if (operation === "users.info") {
      profileReads++;
      // Eve's optional name lookup runs before Waka verifies this new DM sender.
      if (fields.user === "UDIRECT" && ++dmReads === 1) return Response.json({ ok: false, error: "user_not_found" });
      if (fields.user === "ULIMITED") {
        limitedReads++;
        return Response.json({ ok: false, error: "ratelimited" }, { status: 429, headers: { "retry-after": "30" } });
      }
      const profile = fields.user === user
        ? { display_name: "Amber", real_name: "Amber Reviewer", email: "reviewer@example.test" }
        : { display_name: "Blue", real_name: "Blue Author", email: "author@example.test" };
      return Response.json({ ok: true, user: { id: fields.user, team_id: teamId, is_restricted: false, profile } });
    }
    if (operation === "conversations.info") return Response.json(room === "unknown"
      ? { ok: false, error: "missing_scope" }
      : { ok: true, channel: { id: fields.channel, is_channel: true, is_private: false, is_shared: room === "external" } });
    if (operation === "conversations.members") return Response.json({ ok: true, members: [user, "UFOLLOWUP"] });
    if (operation === "users.list") return Response.json({ ok: true, members: [
      { id: user, team_id: teamId, is_restricted: false },
      { id: "UFOLLOWUP", team_id: teamId, is_restricted: room === "guest" },
    ] });
    if (operation === "chat.postMessage") helpPosts.push(fields.text);
    if (operation === "conversations.history") {
      reads.push(fields);
      return Response.json(reads.length === 1
        ? { ok: true, messages: [{ ts: slackTs(Date.now() - 27 * 3_600_000), text: "Earlier discussion" }] }
        : { ok: false, error: "missing_scope" });
    }
    return Response.json({ ok: true, messages: [], channel, ts: root });
  });
  const pending: Promise<unknown>[] = [];
  const sends: { message: string; context?: string[]; turnPolicy?: unknown; auth: NonNullable<MemberAuth["current"]> }[] = [];
  const routes = {
    resolveSession: async () => ({ async *stream() {} }),
    from: () => ({
      send: async (message: string, options: Omit<typeof sends[number], "message">) => {
        sends.push({ ...options, message });
        return { result: async () => ({ outcome: "completed" }) };
      },
      respond: never, cancel: never,
    }),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  const deliver = async (event: object) => {
    const body = eventBody(event, { event_id: randomUUID(), authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }] });
    assert.equal((await slackPostRoute.handler(slackRequest(body, { signedWith: secret }), routes)).status, 200);
    await Promise.all(pending.splice(0));
  };
  const mention = { type: "app_mention", user, channel, channel_type: "channel", text: "<@UBOT> What did we decide?", ts: root };
  await deliver(mention);
  assert.match(sends[0].context?.join("") ?? "", /<slack_channel_context>[\s\S]*Earlier discussion/);
  assert.equal(reads[0].channel, channel);
  assert.equal(reads[0].latest, root);
  assert.equal(reads[0].oldest, undefined);
  const sender = "<sender>\ntype: user\nid: UASK\ndisplay_name: Amber\nreal_name: Amber Reviewer\n</sender>";
  assert.ok(sends[0].message.includes(sender));
  await deliver({ type: "message", channel, channel_type: "channel", user: "ULIMITED", text: "Check the notes",
    ts: slackTs(Date.now() - 2_000), thread_ts: root });
  await deliver({ ...mention, user: "UFOLLOWUP", text: "<@UBOT> What did Amber ask?", ts: slackTs(Date.now(), 2), thread_ts: root });
  const [history, current] = sends[1].message.split("</slack_thread_context>");
  assert.ok(history.includes(sender));
  assert.ok(history.includes("<sender>\ntype: user\nid: ULIMITED\n</sender>"));
  assert.equal(limitedReads, 2, "first-post membership verification is separate from thread profile lookup");
  assert.ok(current.includes("<sender>\ntype: user\nid: UFOLLOWUP\ndisplay_name: Blue\nreal_name: Blue Author\n</sender>"));
  await deliver({ type: "message", channel_type: "im", channel: "DDIRECT", user: "UDIRECT", text: "Hello", ts: slackTs(Date.now(), 3) });
  assert.equal(sends.length, 3, "thread reply and DM");
  const copied = { type: "message", user, channel, channel_type: "channel", text: "<@UBOT> Again", ts: slackTs(Date.now(), 5) };
  await deliver(copied);
  assert.equal(sends.length, 3, "the message copy of a mention waits for app_mention");
  assert.equal(dmReads, 2, "a failed name lookup does not replace sender verification");
  assert.ok(sends[2].message.includes("<sender>\ntype: user\nid: UDIRECT\n</sender>"));
  const edited = slackTs(Date.now(), 4);
  await deliver({ type: "message", subtype: "message_changed", channel, channel_type: "channel", hidden: true, ts: edited, event_ts: edited,
    message: { type: "message", user, text: "<@UBOT> Updated question", ts: root, edited: { user, ts: edited } },
    previous_message: { type: "message", user, text: mention.text, ts: root },
  });
  assert.equal(sends.length, 4, "edit");
  assert.ok(sends[3].message.includes(sender));
  await recordWakaSlackPost(connection.id, channel, root, slackTs(Date.now(), 5));
  const reply = { type: "message", channel_type: "channel", user, channel, text: "And then?", ts: slackTs(Date.now(), 6), thread_ts: root };
  await deliver(reply);
  assert.equal(sends.length, 5);
  assert.equal(sends[4].auth.attributes.slackSearchTs, reply.ts);
  assert.equal(sends[4].auth.attributes.slackFollow, "true");
  assert.equal(reads.length, 1);
  const page = await readCurrentSlackChannelHistory(sends[4].auth, { threadTs: root, limit: 1 });
  assert.equal(page.count, 1);
  assert.equal(page.hasMore, true, "a limited read of the cached thread still reports earlier messages");
  const next = slackTs(Date.now(), 7);
  await deliver({ ...mention, ts: next, thread_ts: next });
  assert.equal(reads.length, 2);
  assert.equal(sends.length, 6);
  assert.match(sends[5].context?.join("") ?? "", /channel-context-unavailable reason="missing_scope"/);
  const help = { ...mention, text: "<@UBOT> HELP", ts: slackTs(Date.now(), 8) };
  await deliver({ ...help, type: "message", channel_type: "im", channel: "DDIRECT", text: "help", ts: slackTs(Date.now(), 9) });
  assert.equal(helpPosts.length, 1);
  assert.ok(helpPosts[0].includes("/docs/channel-slack"));
  assert.equal(sends.length, 6, "DM help bypasses Eve turns, credits and pending interactions");
  assert.equal(reads.length, 2);
  // Channel @mentions and followed threads pass "help" to the model so conversation context is preserved.
  await deliver(help);
  await deliver({ ...help, type: "message", thread_ts: root, text: " Help ", ts: slackTs(Date.now(), 10) });
  assert.equal(helpPosts.length, 1);
  assert.equal(sends.length, 8);
  assert.equal(reads.length, 3);
  assert.equal(limitedReads, 2, "failed profile lookups are cached across replies");
  for (const send of sends.slice(1)) assert.doesNotMatch(send.context?.join("") ?? "", /slack_channel_context/);

  const broadcast = { ...reply, subtype: "thread_broadcast", ts: slackTs(Date.now(), 11) };
  await deliver(broadcast);
  assert.equal(sends.at(-1)!.auth.attributes.slackSearchTs, broadcast.ts);
  assert.equal(sends.at(-1)!.auth.attributes.slackThreadId, channel + ":" + root);
  const editTs = slackTs(Date.now(), 12);
  await deliver({ type: "message", subtype: "message_changed", channel, channel_type: "channel", hidden: true, ts: editTs,
    message: { ...reply, text: "What happened next?", edited: { user, ts: editTs } }, previous_message: reply });
  assert.equal(sends.at(-1)!.auth.attributes.slackSearchTs, reply.ts);

  // Re-evaluate the same thread with warm profiles when its audience changes.
  const before = profileReads;
  for (room of ["external", "unknown", "guest"]) {
    const sent: number = sends.length;
    await deliver({ ...mention, ts: slackTs(Date.now(), sent + 10), thread_ts: root });
    assert.equal(sends.length, sent + 1, room);
    const [history, current] = sends.at(-1)!.message.split("</slack_thread_context>");
    assert.ok(history.includes("display_name: Blue\nreal_name: Blue Author\n</sender>"), room);
    assert.ok(current.includes(sender), room);
  }
  const dm = { type: "message", channel_type: "im", channel: "DASK", user, text: "Hello", ts: slackTs(Date.now(), 25) };
  await deliver(dm);
  assert.ok(sends.at(-1)!.message.includes(sender));
  await deliver({ ...dm, text: "Follow up", thread_ts: dm.ts, ts: slackTs(Date.now(), 26) });
  const [dmHistory, dmCurrent] = sends.at(-1)!.message.split("</slack_thread_context>");
  assert.ok(dmHistory.includes(sender) && dmCurrent.includes(sender));
  const answered = t.mock.method(sessions, "respond", async () => ({}));
  const { orgId, userId } = sends.at(-1)!.auth.attributes;
  const waiting = { keyPrefix: "scheduled-budget", cacheKey: randomUUID() };
  await db.insert(tables.chatStateCache).values({ ...waiting, expiresAt: new Date(Date.now() + 60_000), value: JSON.stringify({
    sessionId: "run", interactionId: "budget", creatorId: userId, auth: { authenticator: "waka-slack", attributes: {
      orgId, threadId: "DASK:" + dm.ts, scheduledRecipientMemberId: sends.at(-1)!.auth.attributes.memberId, scheduledContextMode: "conversation" } } }) });
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, waiting.cacheKey)));
  const messages = sends.length;
  await deliver({ ...dm, text: "Continue", thread_ts: dm.ts, ts: slackTs(Date.now(), 27) });
  assert.equal(answered.mock.callCount(), 1);
  assert.equal(sends.length, messages, "a typed choice answers the scheduled card");
  await deliver({ ...dm, text: "What is new?", ts: slackTs(Date.now(), 28) });
  assert.equal(answered.mock.callCount(), 1, "another thread keeps the card");
  await deliver({ ...dm, text: "What is new?", thread_ts: dm.ts, ts: slackTs(Date.now(), 29) });
  assert.equal(answered.mock.callCount(), 2);
  assert.equal(sends.length, messages + 2);
  assert.equal(sends.at(-1)!.turnPolicy, undefined, "the message waits for its own turn instead of joining the handover");
  assert.equal(profileReads, before + 3, "cached thread and DM profiles are reused; each channel mention re-verifies sender");
  for (room of ["guest", "external", "unknown"]) {
    await deliver({ ...mention, ts: slackTs(Date.now(), sends.length + 40) });
    assert.ok(reads.at(-1)?.oldest, room + " must keep the 24-hour bound even for a member");
  }
  // Slack returned an email address for every sender. No room, internal channel or DM, passes it to the model.
  for (const send of sends) {
    const prompt = send.message + (send.context?.join("") ?? "");
    for (const text of ["email:", "reviewer@example.test", "author@example.test"]) assert.ok(!prompt.includes(text), text);
  }
});

test("Slack inbound timing excludes slow history reads, marks redeliveries and counts rate-limited reads", async t => {
  const connection = await connect();
  const env = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const records: Record<string, unknown>[] = [];
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
  setEventSink({ emit: ({ severityText, attributes }) => { records.push({ ...attributes, severity: severityText }); }, flush: async () => {} });
  t.after(async () => {
    setEventSink(undefined);
    if (env === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = env;
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  const logged = async (name: string) => {
    await new Promise(resolve => setImmediate(resolve));
    return records.filter(record => record.event === name);
  };
  const channel = "CTIMING", user = "UTIMING";
  let release = () => {};
  const slow = new Promise<void>(resolve => { release = resolve; });
  let limited = false;
  t.mock.method(globalThis, "fetch", async (input: Request | string | URL, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    if (operation === "users.info") return Response.json({ ok: true, user: { id: fields.user, team_id: teamId, is_restricted: false,
      profile: { display_name: "Timing", email: "timing@example.test" } } });
    if (operation === "conversations.info") return Response.json({ ok: true, channel: { id: channel, is_channel: true, is_private: false, is_shared: false } });
    if (operation === "conversations.members") return Response.json({ ok: true, members: [user] });
    if (operation === "users.list") return Response.json({ ok: true, members: [{ id: user, team_id: teamId, is_restricted: false }] });
    if (operation === "conversations.history") {
      if (limited) return Response.json({ ok: false, error: "ratelimited" }, { status: 429, headers: { "retry-after": "30" } });
      await slow;
      return Response.json({ ok: true, messages: [{ ts: slackTs(Date.now() - 10_000), text: "private earlier message" }] });
    }
    return Response.json({ ok: true, messages: [], channel });
  });
  const pending: Promise<unknown>[] = [];
  const sends: { context?: string[] }[] = [];
  const routes = {
    resolveSession: async () => ({ async *stream() {} }),
    from: () => ({
      send: async (_message: string, options: { context?: string[] }) => {
        sends.push(options);
        return { result: async () => ({ outcome: "completed" }) };
      },
      respond: never, cancel: never,
    }),
    waitUntil: (task: Promise<unknown>) => pending.push(task),
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  let posts = 0;
  const mention = (targetChannel = channel) => eventBody({ type: "app_mention", user, channel: targetChannel, channel_type: "channel", text: "<@UBOT> private question", ts: slackTs(Date.now(), ++posts) },
    { event_id: randomUUID(), authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }] });
  const deliver = (body: string, options = {}) => slackPostRoute.handler(slackRequest(body, { signedWith: secret, ...options }), routes);

  // Slack is answered, and that answer is timed, while the history read is still running.
  const first = mention();
  assert.equal((await deliver(first)).status, 200);
  const [ack] = await logged("slack.inbound");
  assert.equal((await logged("slack.history_read")).length, 0);
  assert.deepEqual({ org: ack.org_id, ok: ack.ok, accepted: ack.accepted, retry: ack.retry, reason: ack.reason, severity: ack.severity },
    { org: orgId, ok: true, accepted: true, retry: 0, reason: undefined, severity: "INFO" });
  for (const step of ["duration_ms", "verify_ms", "cache_ms", "handoff_ms"]) assert.equal(typeof ack[step], "number", step);

  // Slack redelivers the same event while the first delivery is still being handled.
  assert.equal((await deliver(first, { retry: 1, retryReason: "http_timeout" })).status, 200);
  assert.equal((await deliver(first, { retry: 2, retryReason: "secret free text" })).status, 200);
  release();
  await Promise.all(pending.splice(0));
  assert.equal(sends.length, 1, "one reply for three deliveries");
  assert.deepEqual((await logged("slack.inbound")).slice(1).map(({ retry, reason, accepted }) => ({ retry, reason, accepted })),
    [{ retry: 1, reason: "http_timeout", accepted: false }, { retry: 2, reason: "other", accepted: false }]);
  const [read] = await logged("slack.history_read");
  assert.deepEqual({ org: read.org_id, kind: read.kind, source: read.source, ok: read.ok }, { org: orgId, kind: "channel", source: "slack", ok: true });

  limited = true;
  await deliver(mention());
  await Promise.all(pending.splice(0));
  assert.match(sends[1].context?.join("") ?? "", /<slack_channel_context>[\s\S]*private earlier message/);
  await deliver(mention("CCOLD"));
  await Promise.all(pending.splice(0));
  assert.match(sends[2].context?.join("") ?? "", /channel-context-unavailable reason="rate_limited"/);
  const last = (await logged("slack.history_read")).at(-1)!;
  assert.deepEqual({ ok: last.ok, reason: last.reason, severity: last.severity }, { ok: false, reason: "ratelimited", severity: "WARN" });

  // Requests that fail verification are not recorded, and no record carries message text.
  const count = (await logged("slack.inbound")).length;
  assert.equal((await deliver(mention(), { signedWith: "forged" })).status, 401);
  assert.equal((await logged("slack.inbound")).length, count);
  assert.doesNotMatch(JSON.stringify(records), /private|secret|CTIMING|UTIMING/);
});

test("signed Slack Connect mentions use isolated seatless sessions, respect pauses and requester identity, and refuse non-human senders", async t => {
  const connection = await connect();
  const channel = "CPARTNERS";
  t.mock.property(process, "env", { ...process.env, FLAGS: "", WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId });
  t.after(async () => {
    await db.delete(tables.slackChannelPolicy).where(eq(tables.slackChannelPolicy.organizationId, orgId));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: orgId, slackTeamId: teamId, slackChannelId: channel,
    allowExternalPrompt: true, threadReplyMode: "auto",
  });
  const count = () => db.$count(tables.member, eq(tables.member.organizationId, orgId));
  const seats = await count();
  let shared = false;
  let profileReads = 0;
  let historyReads = 0;
  const notices: string[] = [];
  const helpPosts: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input).split("/").at(-1);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    const id = fields.user;
    if (operation === "users.info") profileReads++;
    if (operation === "users.info") return Response.json({ ok: true, user: {
      id, team_id: id === "UGUEST" ? teamId : "TPARTNER", is_restricted: id === "UGUEST" || id === "UFOREIGNGUEST",
      is_bot: id === "UROBOT", deleted: id === "UGONE", is_stranger: id === "USTRANGER",
      profile: { display_name: "Visitor", real_name: "Partner Visitor", email: "visitor@example.test" },
    } });
    if (operation === "conversations.info") return Response.json({ ok: true, channel: { id: channel, is_ext_shared: shared } });
    if (operation === "conversations.history") {
      historyReads++;
      return Response.json({ ok: true, messages: [
        { ts: slackTs(Date.now() - 60_000), text: "Shared discussion" },
        ...(fields.latest ? [{ ts: slackTs(Date.now() - 27 * 3_600_000), text: "Older discussion" }] : []),
      ] });
    }
    if (operation === "chat.postEphemeral") notices.push(fields.text);
    if (operation === "chat.postMessage" && fields.text?.includes("/docs/channel-slack")) helpPosts.push(fields.text);
    return Response.json({ ok: true, messages: [], channel, ts: slackTs(Date.now(), 1), message_ts: slackTs(Date.now(), 2) });
  });
  const pending: Promise<unknown>[] = [];
  const sends: { address: string; auth: NonNullable<MemberAuth["current"]> }[] = [];
  const messages: string[] = [];
  const contexts: string[] = [];
  const answers: typeof sends = [];
  const routes = {
    resolveSession: async () => ({ async *stream() {
      yield* slackStart(sends[0].auth, "t1");
      yield { type: "interaction.opened", scope: { turnId: "t1" }, data: { interactionId: "lookup" } };
    } }),
    from: (address: string) => ({
      send: async (message: string, { auth, context }: { auth: NonNullable<MemberAuth["current"]>; context?: string[] }) => {
        messages.push(message);
        contexts.push(...context ?? []);
        sends.push({ address, auth });
        return { result: async () => ({ outcome: "completed" }) };
      },
      respond: async (_input: unknown, { auth }: { auth: NonNullable<MemberAuth["current"]> }) => {
        answers.push({ address, auth });
        return { result: async () => ({ outcome: "completed" }) };
      },
      cancel: never,
    }),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  const root = slackTs(Date.now() - 1_000);
  let seq = 0;
  const deliver = async (user: string, mention = true, topLevel = false, help = false) => {
    const event = { type: mention ? "app_mention" : "message", user, team: "TPARTNER", channel, channel_type: "channel",
      ts: slackTs(Date.now(), ++seq), thread_ts: topLevel ? undefined : root, text: help ? (mention ? "<@UBOT> help" : "help") : mention ? "<@UBOT> hello" : "side chat" };
    const body = eventBody(event, { event_id: randomUUID(), authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }] });
    assert.equal((await slackPostRoute.handler(slackRequest(body, { signedWith: secret }), routes)).status, 200);
    await Promise.all(pending.splice(0));
  };
  await deliver("UVISITOR");
  shared = true;
  for (const user of ["UGUEST", "UFOREIGNGUEST", "UROBOT", "UGONE", "USTRANGER"]) await deliver(user);
  const pause = (allowExternalChannels: boolean) => db.update(tables.slackConnection).set({ allowExternalChannels })
    .where(eq(tables.slackConnection.id, connection.id));
  await pause(false);
  await deliver("UVISITOR", true, true);
  assert.equal(notices.at(-1), SLACK_REFUSAL.outside.en);
  await pause(true);
  await recordWakaSlackPost(connection.id, channel, root, slackTs(Date.now(), 1));
  await deliver("UVISITOR", false);
  await deliver("UGUEST", true, true, true);
  await deliver("UFOREIGNGUEST", false, false, true);
  assert.equal(helpPosts.length, 0);
  // External channel "help" is not intercepted with the fixed DM reply: mentions run normally, unmentioned replies stay ignored.
  await deliver("UVISITOR", false, false, true);
  assert.equal(helpPosts.length, 0);
  assert.equal(sends.length, 0);
  await deliver("UVISITOR");
  await deliver("UOTHER");
  await deliver("UVISITOR");
  assert.equal(sends.length, 3);
  assert.ok(messages[0].includes("<sender>\ntype: user\nid: UVISITOR\ndisplay_name: Visitor\nreal_name: Partner Visitor\n</sender>"));
  assert.doesNotMatch(messages.join(""), /email:|@example\.test/);
  assert.notEqual(sends[0].address, sends[1].address);
  assert.deepEqual(sends[0].auth, { authenticator: "waka-slack", principalType: "service", principalId: orgId,
    attributes: { orgId, slackTeamId: teamId, slackUserId: "UVISITOR", slackThreadId: channel + ":" + root, slackExternalSender: "true" } });
  assert.equal(sends[0].address, sends[2].address);
  assert.equal(historyReads, 0);
  await deliver("UVISITOR", true, true);
  assert.equal(sends[3].auth.attributes.slackExternalSender, "true");
  assert.match(contexts.at(-1) ?? "", /<slack_channel_context>[\s\S]*Shared discussion/);
  assert.doesNotMatch(contexts.at(-1) ?? "", /Older discussion/);
  assert.equal(historyReads, 1);
  assert.equal((await readCurrentSlackChannelHistory(sends[3].auth, {})).count, 1);
  assert.equal(historyReads, 2);
  const beforeClick = profileReads;
  const answer = async (user: string) => {
    const click = new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", api_app_id: appId, team: { id: teamId }, user: { id: user }, channel: { id: channel },
      container: { type: "message", channel_id: channel, message_ts: root, thread_ts: root },
      message: { ts: root, thread_ts: root },
      actions: [{ action_id: "eve_input:tool-approval:lookup:button:0", value: "approve", type: "button", action_ts: root }],
    }) }).toString();
    const request = slackRequest(click, { signedWith: secret, contentType: "application/x-www-form-urlencoded" });
    assert.equal((await slackPostRoute.handler(request, routes)).status, 200);
    await Promise.all(pending.splice(0));
  };
  await answer("UVISITOR");
  assert.deepEqual(answers[0], sends[0]);
  await answer("UOTHER");
  assert.deepEqual(answers[1], sends[1]);
  await answer("UGUEST");
  await answer("UROBOT");
  shared = false;
  await answer("UVISITOR");
  shared = true;
  await pause(false);
  await answer("UVISITOR");
  await pause(true);
  await db.update(tables.slackChannelPolicy).set({ allowExternalPrompt: false })
    .where(eq(tables.slackChannelPolicy.organizationId, orgId));
  await answer("UVISITOR");
  assert.equal(answers.length, 2);
  assert.ok("error" in await readCurrentSlackChannelHistory(sends[3].auth, {}));
  assert.equal(historyReads, 2, "an external session loses history access when the policy is disabled");
  assert.ok(profileReads > beforeClick, "approval clicks must recheck the sender");
  assert.equal(sends.length, 4);
  assert.equal(await count(), seats);
});

test("Composed Slack adapter deduplicates Eve and Setall agent session status calls and preserves title ordering", async (t) => {
  const adapter = Reflect.get(slack, "adapter") as Record<string, (...args: unknown[]) => Promise<unknown>> & { state: SlackChannelState };
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels/slack"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");

  const clock = Date.now;
  let elapsed = 0;
  t.mock.method(Date, "now", () => clock() + elapsed);
  const runLifecycle = async (opts: {
    channelId: string;
    threadTs: string;
    auth: Record<string, unknown>;
    extraState?: Record<string, unknown>;
    deliverQuiet?: boolean;
    withPauseResume?: boolean;
    withToolCall?: boolean;
    appTool?: "integration_search" | "integration_execute";
    noReply?: boolean;
    internal?: boolean;
  }) => {
    const timeline: [string, unknown][] = [];
    const view = emptySessionView();
    const session = { id: randomUUID(), auth: { current: opts.auth, initiator: opts.auth }, turn: { id: "turn-1" } };
    const context = new ContextContainer();
    context.set(SessionKey, { sessionId: session.id, ...session });
    const state = {
      ...structuredClone(adapter.state),
      channelId: opts.channelId,
      threadTs: opts.threadTs,
      installationTeamId: teamId,
      triggeringUserId: "U1",
      ...opts.extraState,
    };
    const ctx = {
      session,
      view,
      state,
      slack: {
        channelId: opts.channelId,
        threadTs: opts.threadTs,
        teamId,
        request: async (op: string, body: Record<string, unknown>) => {
          timeline.push([op, body]);
          return { ok: true };
        },
      },
      thread: {
        async post(input: unknown) { timeline.push(["thread.post", input]); return { id: "m1" }; },
        async postEphemeral(user: string, input: unknown) { timeline.push(["thread.postEphemeral", { user, input }]); return { id: "e1" }; },
        async startTyping(text?: string) { timeline.push(["thread.startTyping", text ?? ""]); },
      },
    };
    const emit = async (type: string, data: object = {}) => {
      const baseData = type === "turn.started" ? { turnId: "turn-1", cause: { deliveryId: "d1" }, ...data } : { turnId: "turn-1", ...data };
      const event = { type, data: baseData, scope: { turnId: "turn-1" } };
      if (["turn.started", "model.started", "interaction.opened", "call.requested", "call.settled"].includes(type)) {
        foldLine(view, { facts: [event] }, view.position, { retention: "operational" });
      }
      await contextStorage.run(context, () => adapter[type](event, ctx));
    };
    if (opts.deliverQuiet) {
      await adapter.deliver({ message: "casual reply", state: { quiet: true }, auth: opts.auth }, ctx);
    }
    await emit("turn.started");
    if (opts.internal !== undefined) contextStorage.run(context, () => turnModel.update(() => ({
      turnId: "turn-1", internal: opts.internal!, command: null, commandApplied: false, modelId: "model", displayName: "Model", locale: "zh",
    })));
    foldLine(view, { facts: [{ type: "model.requested", data: { runId: "r1", owner: { turnId: "turn-1" } } }] },
      view.position, { retention: "operational" });
    await emit("model.started", { runId: "r1" });
    if (opts.noReply) {
      await emit("call.requested", { callId: "silent", owner: { runId: "r1" }, capability: { kind: "tool", name: "no_reply" }, input: {} });
      await emit("call.settled", { callId: "silent", outcome: "completed", label: "No reply" });
    }
    if (opts.withToolCall) {
      // Eve coalesces short-lived status changes. Exercise a slow step beyond its hold window.
      elapsed += 5_000;
      await emit("call.requested", { callId: "c1", owner: { runId: "r1" },
        capability: { kind: "tool", name: opts.appTool ?? "read_file", label: "SECRET" },
        input: opts.appTool === "integration_search" ? { service: "notion", query: "SECRET" }
          : opts.appTool ? { actionId: "notion.update_page", account: "SECRET" } : {} });
      elapsed += 5_000;
      await emit("call.settled", { callId: "c1", outcome: "completed", label: "Read file" });
      await emit("model.started", { runId: "r2" });
    }
    if (opts.withPauseResume) {
      await emit("turn.paused");
      await emit("interaction.settled", { interactionId: "int-1", outcome: "accepted" });
      await emit("call.started", { callId: "c2" });
    }
    await emit("turn.settled", { outcome: "completed" });
    return timeline;
  };

  // 1. Interactive DM turn: Waka's processing (with title + initiator_user_id) + rename run strictly before Eve's startTyping,
  // and each lifecycle transition (processing -> suspended -> processing -> active) calls agents.sessions.setStatus exactly once.
  const dmAuth = {
    authenticator: "waka-slack",
    principalType: "user",
    principalId: userId,
    attributes: { orgId, userId, memberId: "m1", slackUserId: "U1", slackTeamId: teamId, slackThreadId: "DDM10:1700.10" },
  };
  const dmTimeline = await runLifecycle({
    channelId: "DDM10",
    threadTs: "1700.10",
    auth: dmAuth,
    extraState: { wakaTypedText: "Summarize Q4 metrics", wakaIsDm: true },
    withPauseResume: true,
  });
  const dmStatusCalls = dmTimeline.filter(([op]) => op === "agents.sessions.setStatus");
  assert.deepEqual(dmStatusCalls, [
    ["agents.sessions.setStatus", { channel_id: "DDM10", thread_ts: "1700.10", status: "processing", initiator_user_id: "U1", title: "Summarize Q4 metrics" }],
    ["agents.sessions.setStatus", { channel_id: "DDM10", thread_ts: "1700.10", status: "suspended" }],
    ["agents.sessions.setStatus", { channel_id: "DDM10", thread_ts: "1700.10", status: "processing" }],
    ["agents.sessions.setStatus", { channel_id: "DDM10", thread_ts: "1700.10", status: "active" }],
  ]);
  const firstSetStatusIdx = dmTimeline.findIndex(([op]) => op === "agents.sessions.setStatus");
  const firstRenameIdx = dmTimeline.findIndex(([op]) => op === "agents.sessions.rename");
  const firstTypingIdx = dmTimeline.findIndex(([op]) => op === "thread.startTyping");
  assert.ok(firstSetStatusIdx >= 0 && firstRenameIdx > firstSetStatusIdx && firstTypingIdx > firstRenameIdx,
    `Expected setStatus -> rename -> startTyping ordering, got: ${JSON.stringify(dmTimeline.map(([op]) => op))}`);

  const workspace = await slackWorkspace(t);
  for (const room of ["internal", "external", "guest"]) for (const appTool of [undefined, "integration_search", "integration_execute"] as const) {
    const internal = room === "internal";
    workspace.room.external = room === "external";
    workspace.room.guest = room === "guest";
    const channelId = internal ? "CPUBLIC" : room === "guest" ? "CGUEST" : "CSHARED";
    const { session, channel } = workspace.makeContext(channelId);
    const auth = session.auth.current;
    const timeline = await runLifecycle({ channelId, threadTs: "123.456", auth, internal, appTool, withToolCall: true,
      extraState: { installationTeamId: channel.metadata.teamId, triggeringUserId: "USENDER" } });
    const typing = timeline.filter(([op]) => op === "thread.startTyping").map(([, text]) => text);
    assert.equal(typing.includes(appTool ? "正在使用 Notion…" : "正在读取文件…"), internal, JSON.stringify(typing));
    assert.ok(!JSON.stringify(typing).includes("SECRET"));
    if (!internal) {
      assert.ok(typing.includes("处理中…"), JSON.stringify(typing));
      assert.doesNotMatch(JSON.stringify(typing), /Notion/);
    }
    assert.equal(typing.at(-1), "");
    assert.equal(timeline.some(([op]) => op === "thread.post" || op.startsWith("chat.")), false);
  }

  // 2. Scheduled turn (even across tool calls) never calls agents.sessions.setStatus.
  const scheduledAuth = {
    authenticator: "waka-slack",
    principalType: "user",
    principalId: userId,
    attributes: { orgId, userId, memberId: "m1", slackUserId: "U1", slackTeamId: teamId, scheduledSegmentId: "seg-1", scheduledOccurrenceId: "occ-1" },
  };
  const scheduledTimeline = await runLifecycle({
    channelId: "DDM10",
    threadTs: "1700.20",
    auth: scheduledAuth,
    withToolCall: true,
  });
  assert.deepEqual(scheduledTimeline.filter(([op]) => op === "agents.sessions.setStatus"), []);

  // 3. Quiet follow turn (including no_reply) never calls agents.sessions.setStatus.
  const quietAuth = {
    authenticator: "waka-slack",
    principalType: "user",
    principalId: userId,
    attributes: { orgId, userId, memberId: "m1", slackUserId: "U1", slackTeamId: teamId, slackThreadId: "C10:1700.30", slackFollow: "true" },
  };
  for (const noReply of [false, true]) {
    const quietTimeline = await runLifecycle({
      channelId: "C10",
      threadTs: "1700.30",
      auth: quietAuth,
      deliverQuiet: true,
      noReply,
    });
    // An empty typing write clears the indicator without showing a status.
    assert.deepEqual(quietTimeline.filter(([op, text]) =>
      op === "agents.sessions.setStatus" || (op === "thread.startTyping" && text !== "")), []);
  }
});

test("Slack content.completed resolves names only in internal rooms and preserves explicit IDs and tables", async (t) => {
  const replyOrgId = randomUUID();
  const replyUserId = randomUUID();
  const replyEmail = `${replyUserId}@example.test`;
  const replyTeamId = "T" + randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
  await db.insert(tables.user).values({ id: replyUserId, email: replyEmail, name: "Reply User", emailVerified: true });
  await db.insert(tables.organization).values({ id: replyOrgId, name: replyOrgId, slug: replyOrgId });
  const connection = await connect(replyOrgId, replyTeamId);
  const member = await db
    .insert(tables.member)
    .values({ id: randomUUID(), organizationId: replyOrgId, userId: replyUserId, role: "admin", createdAt: new Date() })
    .returning()
    .then(([row]) => requireRow(row));
  t.after(async () => {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    await db.delete(tables.organization).where(eq(tables.organization.id, replyOrgId));
    await db.delete(tables.user).where(eq(tables.user.id, replyUserId));
    invalidateSlackConnections();
  });

  let directoryReads = 0;
  t.mock.method(globalThis, "fetch", async (input: Request | string | URL, init?: RequestInit) => {
    const operation = new URL(input instanceof Request ? input.url : input).pathname.split("/").at(-1);
    if (operation === "conversations.info") {
      const id = new URLSearchParams(String(init?.body)).get("channel");
      return Response.json({ ok: true, channel: id === "DDM11" ? { id, is_im: true, user: "UREPLY1" }
        : { id, is_channel: true, is_private: false, is_shared: id === "CSHARED", is_ext_shared: id === "CSHARED" } });
    }
    if (operation === "conversations.members") return Response.json({ ok: true, members: ["UBOT", "UREPLY1"] });
    if (operation === "users.list") {
      if (++directoryReads === 1) throw new Error("Directory unavailable");
      return Response.json({ ok: true, members: [
        { id: "U00000001", team_id: replyTeamId, is_restricted: false, profile: { real_name: "Maya Lin" } },
      ] });
    }
    if (operation === "users.info") {
      return Response.json({ ok: true, user: { id: "UREPLY1", team_id: replyTeamId, is_restricted: false, is_ultra_restricted: false, profile: { email: replyEmail } } });
    }
    return Response.json({ ok: true });
  });

  const adapter = Reflect.get(slack, "adapter") as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels/slack"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");

  const reactions: [string, unknown][] = [];
  const runReply = async (value: string, model?: TurnModel, channelId = "DDM11", outOfCredits = false, follow = false) => {
    const posts: unknown[] = [];
    const view = emptySessionView();
    const slackThreadId = slackContinuationToken({ channelId, threadTs: "1700.40" });
    const auth = {
      authenticator: "waka-slack",
      principalType: "user",
      principalId: replyUserId,
      attributes: { orgId: replyOrgId, userId: replyUserId, memberId: member.id, slackUserId: "UREPLY1", slackTeamId: replyTeamId, slackThreadId, slackMessageTs: "1700.42",
        ...(model?.command && { slackModelCommand: model.command }), ...(follow && { slackFollow: "true" }) },
    };
    const session = { id: randomUUID(), auth: { initiator: auth, current: auth }, turn: { id: "turn-1" } };
    const context = new ContextContainer();
    context.set(SessionKey, session);
    const ctx = {
      session,
      view,
      state: { channelId, threadTs: "1700.40", installationTeamId: replyTeamId, triggeringUserId: "UREPLY1", postedInThread: true },
      slack: {
        channelId,
        threadTs: "1700.40",
        teamId: replyTeamId,
        request: async (op: string, body: unknown) => {
          if (op.startsWith("reactions.")) {
            reactions.push([op, body]);
            if (model?.command === "deep") throw new Error("missing_scope");
          }
          return { ok: true };
        },
      },
      thread: {
        async post(input: unknown) { posts.push(input); return { id: "m1" }; },
        async postEphemeral() { return { id: "e1" }; },
        async startTyping() {},
      },
    };
    await contextStorage.run(context, async () => {
      if (outOfCredits) {
        const facts = [
          { type: "turn.started", data: { turnId: "turn-1", follows: null, cause: { deliveryId: "d1" } } },
          { type: "model.requested", data: { runId: "r1", owner: { turnId: "turn-1" } } },
        ];
        foldLine(view, { facts }, view.position, { retention: "operational" });
        await adapter["turn.settled"]({ type: "turn.settled", data: { turnId: "turn-1", outcome: "cancelled" } }, ctx);
        return;
      }
      if (model) {
        await adapter["turn.started"]({ type: "turn.started", data: { turnId: "turn-1", cause: { deliveryId: "d1" } } }, ctx);
        turnModel.update(() => ({ ...model, turnId: "turn-1" }));
        for (const runId of ["r1", "r2"]) await adapter["model.started"]({ type: "model.started", data: { runId } }, ctx);
      }
      await adapter["content.completed"](
        { type: "content.completed", data: { kind: "text", phase: "reply", runId: "r1", value }, scope: { turnId: "turn-1" } },
        ctx,
      );
      if (model) await adapter["turn.settled"]({ type: "turn.settled", data: { turnId: "turn-1", outcome: "completed" } }, ctx);
    });
    return posts;
  };

  const fast: TurnModel = { modelId: "anthropic/claude-haiku-5.5", command: "fast", commandApplied: true,
    internal: true, locale: "en", displayName: "Claude Haiku 5.5" };
  assert.deepEqual(await runReply("Report", fast), ["Report\n\n_⚡ Fast reply · Claude Haiku 5.5_"]);
  const deep: TurnModel = { ...fast, command: "deep", modelId: "openai/gpt-6.3-astra", displayName: "GPT-6.3 Astra", locale: "zh" };
  assert.deepEqual(await runReply("报告", deep), ["报告\n\n_🧠 深度回复 · GPT-6.3 Astra_"]);
  assert.match(slackModelFooter({ ...fast, locale: "pt-BR" }), /Resposta rápida/);
  assert.match(slackModelFooter({ ...deep, locale: "de" }), /Ausführliche Antwort/);
  assert.deepEqual(await runReply("Report", { ...fast, commandApplied: false }), ["Report"]);
  assert.deepEqual(await runReply("Report", { ...fast, command: null, commandApplied: false }), ["Report"]);
  assert.deepEqual(reactions, ["zap", "brain", "eyes", "eyes"].flatMap(name => ["reactions.add", "reactions.remove"].map(op =>
    [op, { channel: "DDM11", timestamp: "1700.42", name }])));
  reactions.length = 0;
  assert.deepEqual(await runReply("Report", { ...fast, command: null, commandApplied: false, internal: false }, "CSHARED"), []);
  assert.deepEqual(await runReply("Report", { ...fast, commandApplied: false }, "DDM11", false, true), ["Report"]);
  assert.deepEqual(reactions, [], "no reaction in an external room or for an ineffective command in a followed message");
  // 1. Plain reply with bare @U ID wraps it as <@U...> before posting markdown.
  const plainPosts = await runReply("Here is the pass. @U0C9FQPDK3L, tell me what to cross-check.");
  assert.deepEqual(plainPosts, ["Here is the pass. <@U0C9FQPDK3L>, tell me what to cross-check."]);

  // 2. Reply with a compact Markdown table sends Block Kit markdown + table blocks and normalizes @U mentions.
  const tablePosts = await runReply([
    "@U0C9FQPDK3L Cheapest nonstops:",
    "",
    "| Airline | Out | Back |",
    "| --- | --- | --- |",
    "| Frontier | $44 | $158 |",
    "| Southwest | $174 | $210 |",
    "",
    "I'd pick Southwest.",
  ].join("\n"));
  assert.equal(tablePosts.length, 1);
  const posted = tablePosts[0] as { blocks: { type: string }[]; text: string };
  assert.ok(Array.isArray(posted.blocks));
  assert.deepEqual(posted.blocks.map((b) => b.type), ["markdown", "table", "markdown"]);
  assert.match(JSON.stringify(posted.blocks[0]), /<@U0C9FQPDK3L>/);
  assert.match(posted.text, /<@U0C9FQPDK3L>/);

  assert.deepEqual(await runReply("Draft for @Maya Lin"), ["Draft for @Maya Lin"]);
  assert.deepEqual(await runReply("Done", undefined, "CROOM"), ["Done"]);
  assert.equal(directoryReads, 0);
  assert.deepEqual(await runReply("@Maya Lin", undefined, "CROOM"), ["@Maya Lin"], "lookup failure still delivers");
  assert.deepEqual(await runReply("@Maya Lin", undefined, "CROOM"), ["<@U00000001>"]);
  assert.deepEqual(await runReply("@Maya Lin"), ["@Maya Lin"], "DM drafts never use a warm cache");
  const footer = slackModelFooter(fast);
  assert.deepEqual(await runReply("@Maya Lin", fast), ["@Maya Lin" + footer]);
  assert.deepEqual(await runReply("@Maya Lin", fast, "CROOM"), ["<@U00000001>" + footer]);
  const table = "| Owner | Status |\n| --- | --- |\n| @Maya Lin | Done |";
  const [reply] = await runReply(table, fast, "CROOM") as [typeof posted];
  assert.equal(reply.text, table.replace("@Maya Lin", "<@U00000001>") + footer);
  assert.match(JSON.stringify(reply.blocks[0]), /"user_id":"U00000001"/);
  assert.deepEqual(reply.blocks.slice(1), [{ type: "markdown", text: footer.trim() }]);
  assert.equal(directoryReads, 2);

  // Credits that run out after the turn's first model call must not leave the thread without an answer.
  const billing = process.env.WAKA_BILLING;
  t.after(() => {
    if (billing === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = billing;
  });
  process.env.WAKA_BILLING = "1";
  assert.deepEqual(await runReply("", undefined, "DDM11", true), [
    `Your team ran out of credits, so I stopped before finishing. Add credits in [Billing](http://localhost:3000/billing?org=${replyOrgId}), then ask me to continue.`,
  ]);
});

test("a signed Slack DM continuation uses the original scheduled identity and a changed DM peer cannot extend it", async t => {
  const workspace = await slackWorkspace(t);
  const { ctx } = await scheduledToolsContext(workspace, "DCREATOR:123.456", "personal");
  const { session } = ctx;
  const interactionId = randomUUID();
  t.after(() => closeScheduledBudget(interactionId));
  const respond = t.mock.method(sessions, "respond", async () => ({}));
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0,
    checkpoint: { steps: 3, progress: "Saved sales. Expenses remain." } }));
  const adapter = Reflect.get(slack, "adapter");
  const posts: { text: string; blocks: { elements: { action_id: string; value: string }[] }[] }[] = [];
  const slackHandle = { ...ctx.channel.metadata, request: t.mock.fn(async () => ({ ok: true })) };
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels/slack"));
  const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
  const channel = { session, view: emptySessionView(), state: structuredClone(adapter.state), slack: slackHandle,
    thread: { post: async (body: typeof posts[number]) => { posts.push(body); return { id: "1800.1" }; } } };
  const opened = { type: "interaction.opened", data: { interactionId, request: { kind: "budget" } } };
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const context = new ContextContainer();
  context.set(SessionKey, { ...session, sessionId: session.id });
  await contextStorage.run(context, () => adapter["interaction.opened"](opened, channel));
  assert.equal(posts.length, 1);
  assert.match(posts[0].text, /Saved sales. Expenses remain./);
  const buttons = posts[0].blocks[1].elements;
  assert.deepEqual(buttons.map(button => button.action_id), ["scheduled_continue", "scheduled_stop-here"]);
  const pending: Promise<unknown>[] = [];
  const routes = { waitUntil: (result: Promise<unknown>) => pending.push(result) } as unknown as RouteHandlerArgs<SlackChannelState>;
  const click = async (signedWith: string, user: string) => {
    const body = new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", api_app_id: "AAPP", team: { id: slackHandle.teamId }, user: { id: user }, channel: { id: "DCREATOR" },
      actions: [{ type: "button", ...buttons[0] }],
    }) }).toString();
    const request = slackRequest(body, { signedWith, contentType: "application/x-www-form-urlencoded" });
    const response = await slackPostRoute.handler(request, routes);
    await Promise.all(pending.splice(0));
    return response.status;
  };
  assert.equal(await click("invalid", "USENDER"), 401);
  assert.equal(await click(secret, "ULISTENER"), 200);
  assert.equal(respond.mock.callCount(), 0);
  assert.equal(await click(secret, "USENDER"), 200);
  assert.deepEqual(respond.mock.calls[0].arguments, [session.id, [{ interactionId, optionId: "approve", text: "continue" }], { auth: session.auth.current }]);
  workspace.room.peer = "ULISTENER";
  await click(secret, "USENDER");
  assert.deepEqual(respond.mock.calls[1].arguments[1], [{ interactionId, optionId: "approve", text: "unavailable" }]);
  await contextStorage.run(context, () => adapter["interaction.settled"]({ data: { interactionId, response: { text: "continue" } } }, channel));
  assert.equal(slackHandle.request.mock.callCount(), 1);
});

test("a step of a run gets its card in the creator's Slack DM, opens in full and shows how it ended", async t => {
  const workspace = await slackWorkspace(t);
  const { ctx } = await scheduledToolsContext(workspace, "DCREATOR:123.456", "personal");
  const { session } = ctx, respond = t.mock.method(sessions, "respond", async () => ({}));
  const adapter = Reflect.get(slack, "adapter"), requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels/slack"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js"), context = new ContextContainer();
  context.set(requireEve("#context/keys.js").SessionKey, { ...session, sessionId: session.id });
  type Button = { action_id: string; value: string; style?: string; text: { text: string } };
  const posts: { text: string; blocks: { elements: Button[] }[] }[] = [], updates: { text: string }[] = [], modals: string[] = [];
  const state = structuredClone(adapter.state);
  const slackHandle = { ...ctx.channel.metadata, request: async (_method: string, body: { text: string }) => { updates.push(body); return { ok: true }; } };
  const emit = (step: Awaited<ReturnType<typeof askedStep>>, event: { type: string }) => contextStorage.run(context, () => adapter[event.type](event, { session, view: step.folded, state, slack: slackHandle,
    thread: { post: async (body: typeof posts[number]) => { posts.push(body); return { id: "1800." + posts.length }; } } }));
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (!String(url).endsWith("/views.open")) return fetch(url, init);
    modals.push(String(init.body));
    return Response.json({ ok: true });
  });
  const click = async (button: Button, user = "USENDER") => {
    const work: Promise<unknown>[] = [];
    const body = new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", api_app_id: "AAPP", trigger_id: "trigger", team: { id: slackHandle.teamId }, user: { id: user },
      channel: { id: "DCREATOR" }, actions: [{ type: "button", ...button }] }) }).toString();
    await slackPostRoute.handler(slackRequest(body, { signedWith: secret, contentType: "application/x-www-form-urlencoded" }), { waitUntil: (task: Promise<unknown>) => work.push(task) } as never);
    await Promise.all(work);
  };
  const review = Array.from({ length: 100 }, (_, i) => "Line " + i).join("\n");
  const step = await askedStep(session, { review, body: "Line 0\n" + shownPartLine("en") });
  t.after(() => closeScheduledBudget(step.interactionId));
  await emit(step, step.opened);
  const buttons = posts[0]!.blocks[1]!.elements;
  assert.deepEqual(buttons.map(button => [button.action_id, button.text.text, button.style]), [["scheduled_once", "Only this time", "primary"], ["scheduled_always", "Always for this task", undefined],
    ["scheduled_dont-allow", "Don't allow", "danger"], ["scheduled_view", "View all", undefined]]);
  await click(buttons[3]!, "ULISTENER");
  assert.equal(modals.length, 0, "someone else cannot open it");
  await click(buttons[3]!);
  assert.match(modals[0]!, /Line(?:\+|%20| )99/);
  assert.equal(respond.mock.callCount(), 0, "reading it answers nothing");
  await click(buttons[0]!, "ULISTENER");
  assert.equal(respond.mock.callCount(), 0);
  await click(buttons[0]!);
  await click(buttons[0]!);
  assert.equal(respond.mock.callCount(), 1, "a double click answers once");
  assert.deepEqual((respond.mock.calls[0]!.arguments as unknown[])[1], [{ interactionId: step.interactionId, optionId: "approve", text: "once" }]);
  await emit(step, step.settled("once"));
  assert.match(updates.at(-1)!.text, /Approved for this time\.$/);

  for (const [text, outcome, saved] of [["always", "Approved for every run of this task.", true], ["always", "Approved for this time only. The task or a setting changed meanwhile.", false],
    [STEP_ANSWERS["dont-allow"], "Not allowed. I'll skip this step.", false], [STEP_ANSWERS.expired, "No answer, so I'll skip this step.", false], [STEP_ANSWERS.message, "You wrote something else, so I'll skip this step.", false]] as const) {
    const next = await askedStep(session);
    await emit(next, next.opened);
    assert.equal(posts.at(-1)!.blocks[1]!.elements.length, 3, "a complete card has nothing more to open");
    if (saved) await next.saveAlways();
    await emit(next, next.settled(text));
    assert.ok(updates.at(-1)!.text.endsWith("\n\n" + outcome), outcome);
    await closeScheduledBudget(next.interactionId);
  }
});

/** Presses a button under a message of Waka. It returns what Waka then sends to the message's response URL. */
function slackButtons(t: TestContext, slackTeamId: string) {
  const answers: { text: string; replace_original: boolean; blocks?: { type: string; text?: { text: string } | string }[] }[] = [];
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://hooks.slack.com/")) return fetch(input, init);
    answers.push(JSON.parse(String(init?.body)));
    return new Response("ok");
  });
  const pending: Promise<unknown>[] = [];
  const routes = { waitUntil: (result: Promise<unknown>) => pending.push(result) } as unknown as RouteHandlerArgs<SlackChannelState>;
  return async (user: string, button: { action_id: string; value: string }, { signedWith = secret, channel = "DCREATOR", blocks }: { signedWith?: string; channel?: string; blocks?: object[] } = {}) => {
    const body = new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", api_app_id: "AAPP", team: { id: slackTeamId }, user: { id: user }, channel: { id: channel }, message: { blocks },
      response_url: "https://hooks.slack.com/actions/T1/1/x", actions: [{ type: "button", ...button }],
    }) }).toString();
    const response = await slackPostRoute.handler(slackRequest(body, { signedWith, contentType: "application/x-www-form-urlencoded" }), routes);
    await Promise.all(pending.splice(0));
    return { status: response.status, answers: answers.splice(0) };
  };
}

test("legacy interaction questions have expired and cannot pause an automation", async t => {
  const workspace = await slackWorkspace(t);
  const { ctx, task } = await scheduledToolsContext(workspace, "CROOM");
  const askedAt = new Date().toISOString();
  await db.insert(tables.chatStateCache).values({ keyPrefix: QUIET_TASK_PREFIX, cacheKey: task.id, value: askedAt });
  await db.update(tables.reminder).set({ status: "active", nextRunAt: new Date(Date.now() + 3_600_000) }).where(eq(tables.reminder.id, task.id));
  const status = async () => (await db.query.reminder.findFirst({ where: { id: task.id } }))?.status;
  const press = slackButtons(t, ctx.channel.metadata.teamId);
  const click = async (user: string, { action = QUIET_ACTIONS.pause, ...options }: { signedWith?: string; channel?: string; action?: string } = {}) => {
    const { status, answers } = await press(user, { action_id: action, value: JSON.stringify({ id: task.id, askedAt }) }, options);
    return [status, ...answers.map(answer => [answer.text, answer.replace_original])];
  };
  assert.deepEqual(await click("USENDER", { signedWith: "invalid" }), [401]);
  assert.deepEqual(await click("USENDER", { channel: "CROOM" }), [200]);
  const [, refused] = await click("ULISTENER") as [number, [string, boolean]];
  assert.equal(refused[1], false);
  assert.equal(await status(), "active", "nobody else can answer");
  const expired = [200, ["This question has expired. No action is needed. To change the schedule, open Automations.", false]];
  assert.deepEqual(await click("USENDER"), expired);
  assert.deepEqual(await click("USENDER", { action: QUIET_ACTIONS.keep }), expired);
  assert.equal(await status(), "active");
});

test("a first update comes with a button that has it come every weekday, for its reader, in their DM", async t => {
  // At 08:28 the first update would be due at 08:30, the same time as the daily one.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-30T12:00:00Z") });
  const workspace = await slackWorkspace(t);
  const { orgId: organizationId, userId: createdByUserId, memberId } = workspace;
  const slackTeamId = workspace.makeContext("DCREATOR").channel.metadata.teamId;
  const posts: { channel: string; text: string | null; blocks: { type: string; text?: string; elements?: { action_id: string; value: string; text: { text: string } }[] }[] }[] = [];
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/conversations.open")) return Response.json({ ok: true, channel: { id: "DCREATOR" } });
    if (!String(input).endsWith("/chat.postMessage")) return fetch(input, init);
    const fields = new URLSearchParams(String(init?.body));
    posts.push({ channel: fields.get("channel")!, blocks: JSON.parse(fields.get("blocks") ?? "[]"), text: fields.get("markdown_text") });
    return Response.json({ ok: true, channel: "DCREATOR", ts: "1.1", message: {} });
  });
  await planFirstUpdate({ orgId: organizationId, slackTeamId, slackUserId: "USENDER", name: "Mia", expiresAt: 0 }, { userId: createdByUserId, memberId }, "en");
  const current = () => db.query.reminder.findFirst({ where: { organizationId, createdByUserId } }).then(requireRow);
  const { id, nextRunAt } = await current();
  /** Runs the update when it is due and delivers what it wrote. */
  const deliver = async (at: Date, text: string) => {
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async job => { jobs.push(job); }, at, { reminderIds: [id] });
    const auth = jobs[0]!.auth;
    const { connection, teamId, channelId } = await requireSlackDeliveryTarget(organizationId, auth.attributes, { channelId: "DCREATOR" });
    const adapter = Reflect.get(slack, "adapter");
    const channel = adapter.createAdapterContext({ state: { ...structuredClone(adapter.state), teamId, installationTeamId: teamId, channelId, threadTs: "" } });
    await slackWebhookContext.run({ connection }, () => postScheduledSlackResult({ channel, session: { id: randomUUID(), auth: { current: auth, initiator: auth }, turn: { id: randomUUID() } } } as never,
      String(Reflect.get(auth.attributes, "scheduledSegmentId")), text, true, randomUUID()));
    return posts.splice(0);
  };
  const [first, ...more] = await deliver(nextRunAt!, "* **2 pull requests** wait for you.");
  assert.deepEqual([first?.channel, more], ["DCREATOR", []]);
  assert.deepEqual(first?.blocks.map(block => block.type), ["markdown", "actions"]);
  assert.equal(first?.blocks[0]?.text, "All set. Here's your first update.\n\n* **2 pull requests** wait for you.");
  const button = first?.blocks[1]?.elements?.[0];
  assert.equal(button?.text.text, "Send every weekday at 8:30");

  const press = slackButtons(t, slackTeamId);
  const kind = async () => (await current()).kind;
  assert.equal((await press("USENDER", button, { signedWith: "invalid" })).status, 401);
  assert.deepEqual(await press("USENDER", button, { channel: "CROOM" }), { status: 200, answers: [] });
  assert.deepEqual((await press("ULISTENER", button)).answers.map(answer => answer.replace_original), [false]);
  assert.equal(await kind(), "once", "nobody else can answer");
  const [answer] = (await press("USENDER", button, { blocks: first?.blocks })).answers;
  assert.equal(answer?.replace_original, true);
  assert.deepEqual(answer?.blocks?.map(block => block.type), ["markdown", "section"], "the update stays, and the button is gone");
  const daily = await current();
  assert.deepEqual([daily.id, daily.status, daily.kind, daily.minuteOfDay, daily.weekdays], [id, "active", "weekly", 8 * 60 + 30, [1, 2, 3, 4, 5]]);
  const [next] = await deliver(daily.nextRunAt!, "* **1 pull request** waits for you.");
  assert.doesNotMatch(JSON.stringify(next), /first update|every weekday/);

  await db.update(tables.reminder).set({ status: "cancelled", nextRunAt: null }).where(eq(tables.reminder.id, id));
  const [gone] = (await press("USENDER", button)).answers;
  assert.deepEqual([gone?.replace_original, gone?.text], [false, "This update was deleted. If you want it back, tell me here."]);
});

test("the creator's reply under a stopped run's Slack notice brings its steps, and anyone else's stays as it is today", async t => {
  const bobId = randomUUID();
  const workspace = await slackWorkspace(t, { UBOB: bobId + "@example.test" });
  const { orgId, room, makeContext } = workspace;
  await db.insert(tables.user).values({ id: bobId, name: "Bob", email: bobId + "@example.test", emailVerified: true });
  await db.insert(tables.member).values({ id: `m-${orgId}-${bobId}`, organizationId: orgId, userId: bobId, role: "admin" });
  t.after(() => dropTestUsers([bobId]));
  const { teamId } = makeContext("CPUBLIC").channel.metadata;
  const connection = await db.query.slackConnection.findFirst({ where: { slackTeamId: teamId } }).then(requireRow);
  const directory = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) =>
    /conversations\.replies|setStatus/.test(String(input instanceof Request ? input.url : input)) ? Response.json({ ok: true, messages: [] }) : directory(input, init));
  const adapter = Reflect.get(slack, "adapter");
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels/slack"));
  const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const posts: unknown[] = [];
  const play = async (type: string, data: object, session: { id: string; auth: object; turn: { id: string } }, channelId: string, threadTs: string, model?: "completed" | "interrupted") => {
    const view = emptySessionView();
    if (model) foldLine(view, { facts: [
      { type: "turn.started", data: { turnId: session.turn.id, follows: null, cause: { deliveryId: "d" } } },
      { type: "model.requested", data: { runId: "r", owner: { turnId: session.turn.id } } },
      { type: "call.requested", data: { callId: "c", owner: { turnId: session.turn.id }, capability: { kind: "tool", name: "send_email" }, input: {} } },
      { type: "model.settled", data: { runId: "r", outcome: model } },
    ] }, view.position, { retention: "operational" });
    const context = new ContextContainer();
    context.set(SessionKey, session);
    const handle = { channelId, threadTs, teamId, request: async () => ({ ok: true }) };
    await contextStorage.run(context, () => adapter[type]({ type, data, scope: { turnId: session.turn.id } },
      { state: { ...structuredClone(adapter.state), channelId, threadTs, installationTeamId: teamId, postedInThread: true }, session, view,
        thread: { post: async (body: unknown) => { posts.push(body); return { id: "1" }; }, startTyping: async () => {} }, slack: handle }));
  };
  const fail = (session: Parameters<typeof play>[2], channelId: string, threadTs: string, model?: "completed" | "interrupted") =>
    play("turn.settled", { turnId: session.turn.id, outcome: "failed", error: { code: "server_error" } }, session, channelId, threadTs, model);
  let stoppedRunId = "";
  /** A real due run that fails in the thread and posts its notice there. */
  const stop = async (channelId: string, threadTs: string, visibility: "org" | "personal") => {
    const { ctx } = await scheduledToolsContext(workspace, channelId + ":" + threadTs, visibility);
    const start = posts.length;
    await fail(ctx.session, channelId, threadTs);
    stoppedRunId = String(Reflect.get(ctx.session.auth.current.attributes, "scheduledOccurrenceId"));
    assert.equal(posts.length, start + 1);
    await recordWakaSlackPost(connection.id, channelId, threadTs);
    return JSON.stringify(posts.at(-1));
  };
  type Options = { auth: NonNullable<MemberAuth["current"]>; context?: string[]; turnPolicy?: { principal?: string } };
  const sends: { message: unknown; options: Options }[] = [];
  let sendFails = false;
  const events: object[] = [];
  const pending: Promise<unknown>[] = [];
  const routes = {
    resolveSession: async () => ({ async *stream() { yield* events; } }),
    from: () => ({ respond: never, cancel: never, send: async (message: unknown, options: Options) => {
      sends.push({ message, options });
      if (sendFails) throw new Error("Eve is down");
      return {};
    } }),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as RouteHandlerArgs<SlackChannelState>;
  let seq = 0;
  const reply = async (channel: string, thread: string | undefined, user: string, text: string, extra: object = {}) => {
    const start = sends.length;
    const body = JSON.stringify({ type: "event_callback", api_app_id: "AAPP", team_id: teamId, event_id: randomUUID(),
      authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }],
      event: { type: "message", channel, channel_type: channel.startsWith("D") ? "im" : "channel", user, text, ts: slackTs(Date.now(), ++seq), ...(thread && { thread_ts: thread }), ...extra } });
    assert.equal((await slackPostRoute.handler(slackRequest(body, { signedWith: secret }), routes)).status, 200);
    await Promise.all(pending.splice(0));
    const sent = sends.slice(start);
    assert.equal(sent.length, 1, text);
    return sent[0]!;
  };
  const resumed = ({ options }: { options: Options }) => options.context?.find(text => text.includes("their own scheduled task stopped part-way"));

  const root = slackTs(Date.now() - 5_000);
  assert.match(await stop("CPUBLIC", root, "org"), /The person who created the automation can continue it by replying in this thread\./);
  // Bob is an admin, and mentions Waka or not. Nothing about the run reaches his turn.
  for (const extra of [{}, { type: "app_mention" }]) {
    const sent = await reply("CPUBLIC", root, "UBOB", (Object.keys(extra).length ? "<@UBOT> " : "") + "continue", extra);
    assert.equal(sent.options.context, undefined);
    assert.equal(sent.options.auth.attributes.continuedRun, undefined);
  }
  // While a request is open in the thread, a reply may belong to that.
  events.push({ type: "delivery.admitted", data: { deliveryId: "d", principal: { id: workspace.userId, type: sends[0]!.options.auth.principalType, issuer: `slack:${connection.id}:${workspace.memberId}:USENDER` } } },
    { type: "turn.started", data: { turnId: "t", cause: { deliveryId: "d" } } }, { type: "interaction.opened", scope: { turnId: "t" }, data: { interactionId: "i" } });
  assert.equal(resumed(await reply("CPUBLIC", root, "USENDER", "Make it shorter with bullet points")), undefined);
  events.length = 0;
  // Only a file, without a mention.
  const file = await reply("CPUBLIC", root, "USENDER", "", { subtype: "file_share", files: [] });
  assert.match(resumed(file)!, /Task: "Digest"/);
  assert.doesNotMatch(resumed(file)!, /Update the sales report/);
  assert.equal(file.options.auth.attributes.slackFollow, "true", "no_reply stays possible");
  assert.match(JSON.stringify(file.message), /Call `no_reply`/);
  // The run continues under its creator's account, so the reply does not join a turn that a colleague started.
  assert.equal(file.options.turnPolicy, undefined);
  const next = await reply("CPUBLIC", root, "USENDER", "and add last week");
  assert.equal(resumed(next), undefined);
  assert.equal(next.options.turnPolicy?.principal, "retain");

  // A failed turn is reported to the person who followed the notice, and stays silent for any other unmentioned reply.
  room.members = ["UBOT", "USENDER"];
  const turn = (attributes: object) => {
    const current = { ...file.options.auth, attributes };
    return { id: randomUUID(), auth: { current, initiator: current }, turn: { id: randomUUID() } };
  };
  const before = posts.length;
  await fail(turn({ ...file.options.auth.attributes, continuedRun: undefined }), "CPUBLIC", root);
  assert.equal(posts.length, before);
  await fail(turn(file.options.auth.attributes), "CPUBLIC", root, "completed");
  assert.equal(posts.length, before + 1);
  assert.equal(resumed(await reply("CPUBLIC", root, "USENDER", "continue")), undefined, "the conversation has the steps");
  // Without credits the turn ends before the model reads them, so the next reply brings them again.
  await fail(turn(file.options.auth.attributes), "CPUBLIC", root);
  const retried = resumed(await reply("CPUBLIC", root, "USENDER", "continue"))!;
  assert.match(retried, /Task: "Digest"/);
  assert.doesNotMatch(retried, /already continued/);
  // A tool may have run before the first model call was cut off. The next reply is warned.
  await fail(turn(file.options.auth.attributes), "CPUBLIC", root, "interrupted");
  assert.match(resumed(await reply("CPUBLIC", root, "USENDER", "continue"))!, /already continued this run at 20/);

  // A direct chat shows the whole run. A message outside the thread is not a reply to the notice.
  const dmRoot = slackTs(Date.now() - 4_000);
  assert.match(await stop("DCREATOR", dmRoot, "personal"), /Reply in this thread to continue it\./);
  assert.equal(resumed(await reply("DCREATOR", undefined, "USENDER", "continue")), undefined);
  assert.match(resumed(await reply("DCREATOR", dmRoot, "USENDER", "continue"))!, /Task instruction: "Update the sales report"/);

  // A time-limit card of another run in the thread comes first, although that run has its own session.
  const cardRoot = slackTs(Date.now() - 3_800, 11);
  await stop("DCREATOR", cardRoot, "personal");
  const card = { keyPrefix: "scheduled-budget", cacheKey: randomUUID() };
  await db.insert(tables.chatStateCache).values({ ...card, expiresAt: new Date(Date.now() + 60_000), value: JSON.stringify({ sessionId: "other", interactionId: "i",
    creatorId: workspace.userId, auth: { authenticator: "waka-slack", attributes: { orgId, threadId: "DCREATOR:" + cardRoot, scheduledContextMode: "task" } } }) });
  assert.equal(resumed(await reply("DCREATOR", cardRoot, "USENDER", "continue")), undefined);
  await db.delete(tables.chatStateCache).where(and(eq(tables.chatStateCache.keyPrefix, card.keyPrefix), eq(tables.chatStateCache.cacheKey, card.cacheKey)));
  // Eve may have taken a message whose send failed, so it does not go out again as an ordinary one.
  sendFails = true;
  assert.ok(resumed(await reply("DCREATOR", cardRoot, "USENDER", "continue")));
  sendFails = false;
  assert.ok(resumed(await reply("DCREATOR", cardRoot, "USENDER", "continue")));

  // In a muted thread only a mention gets an answer, so the notice names the run page.
  const mutedRoot = slackTs(Date.now() - 3_700, 12);
  await recordWakaSlackPost(connection.id, "CPUBLIC", mutedRoot);
  assert.ok(await muteSlackThread(connection.id, "CPUBLIC", mutedRoot, slackTs(Date.now())));
  assert.match(await stop("CPUBLIC", mutedRoot, "org"), /can continue it from the run page/);

  // A result that Waka itself reported as unfinished says the same, and its thread continues the run.
  const partialRoot = slackTs(Date.now() - 3_500);
  const { ctx } = await scheduledToolsContext(workspace, "CPUBLIC:" + partialRoot);
  await recordScheduledOutcome(String(Reflect.get(ctx.session.auth.current.attributes, "scheduledSegmentId")), "partial");
  await play("content.completed", { partId: "p", kind: "text", phase: "reply", value: "The stock file is missing." }, ctx.session, "CPUBLIC", partialRoot);
  await recordWakaSlackPost(connection.id, "CPUBLIC", partialRoot);
  assert.match(JSON.stringify(posts.at(-1)), /The stock file is missing\..*can continue it by replying in this thread\./);
  assert.match(resumed(await reply("CPUBLIC", partialRoot, "USENDER", "Here is the link"))!, /Why it stopped: partial/);

  // A later run of the same task that finished in the thread settles the notice; another task's result does not.
  const laterRoot = slackTs(Date.now() - 3_200);
  const deliver = async (sameTask: boolean, unread = false) => {
    const stopped = stoppedRunId;
    const { ctx: later, task } = await scheduledToolsContext(workspace, "CPUBLIC:" + laterRoot);
    if (unread) await db.insert(tables.chatStateCache).values({ keyPrefix: QUIET_TASK_PREFIX, cacheKey: task.id, value: new Date(Date.now() - 8 * 86_400_000).toISOString() });
    const attributes = later.session.auth.current.attributes;
    if (sameTask) {
      const { reminderId } = await db.query.reminderOccurrence.findFirst({ where: { id: String(Reflect.get(attributes, "scheduledOccurrenceId")) } }).then(requireRow);
      await db.update(tables.reminderOccurrence).set({ reminderId, scheduledAt: new Date(Date.now() - 86_400_000) }).where(eq(tables.reminderOccurrence.id, stopped));
    }
    await recordScheduledOutcome(String(Reflect.get(attributes, "scheduledSegmentId")));
    await play("content.completed", { partId: "p", kind: "text", phase: "reply", value: "All done." }, later.session, "CPUBLIC", laterRoot);
    assert.match(JSON.stringify(posts.at(-1)), /All done\./);
  };
  await stop("CPUBLIC", laterRoot, "org");
  await deliver(true);
  assert.equal(resumed(await reply("CPUBLIC", laterRoot, "USENDER", "continue")), undefined, "the task finished since");
  await stop("CPUBLIC", laterRoot, "org");
  await deliver(false);
  assert.match(resumed(await reply("CPUBLIC", laterRoot, "USENDER", "continue"))!, /Why it stopped/, "another task finished");
  await stop("CPUBLIC", laterRoot, "org");
  await deliver(false, true);
  assert.doesNotMatch(JSON.stringify(posts.at(-1)), /this now runs once a week/);
  assert.match(resumed(await reply("CPUBLIC", laterRoot, "USENDER", "continue"))!, /Why it stopped/, "a legacy question cannot change the stopped run");
});

test("Slack Connect external follow-up without mention: internal-mentioned threads only, zero-API local filter, approval exclusion, same-sender steering and cross-sender coalescing", async t => {
  const connection = await connect();
  const channel = "CEXTFOLLOW";
  t.mock.property(process, "env", { ...process.env, FLAGS: "", WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId });
  t.after(async () => {
    await clearSlackThreadCache(connection.id);
    await db.delete(tables.slackChannelPolicy).where(eq(tables.slackChannelPolicy.organizationId, orgId));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: orgId, slackTeamId: teamId, slackChannelId: channel,
    allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview",
  });

  let apiCalls = 0;
  let throwOnSecondResolve = false;
  let resolveCountInEvent = 0;
  const notices: string[] = [];
  const posts: string[] = [];
  let teamHasOpenInteraction = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const op = url.split("/").at(-1);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    if (op === "users.info" || op === "conversations.info") apiCalls++;
    if (op === "users.info") {
      const id = fields.user;
      if (id === "UINTERNAL") {
        return Response.json({ ok: true, user: { id, team_id: teamId, is_restricted: false, profile: { display_name: "Alice", email } } });
      }
      if (id === "UEXT1" || id === "UEXT2" || id === "UEXT3") {
        return Response.json({ ok: true, user: { id, team_id: "TPARTNER", is_restricted: false, profile: { display_name: id } } });
      }
      if (id === "UFOREIGNGUEST") {
        return Response.json({ ok: true, user: { id, team_id: "TPARTNER", is_restricted: true, profile: { display_name: "Guest" } } });
      }
      if (id === "UROBOT") {
        return Response.json({ ok: true, user: { id, team_id: "TPARTNER", is_bot: true } });
      }
      return Response.json({ ok: false, error: "user_not_found" });
    }
    if (op === "conversations.info") return Response.json({ ok: true, channel: { id: channel, is_ext_shared: true } });
    if (op === "chat.postEphemeral") notices.push(fields.text ?? "");
    if (op === "chat.postMessage") posts.push(fields.text ?? "");
    return Response.json({ ok: true, messages: [], channel, ts: slackTs(Date.now(), 1) });
  });

  const pending: Promise<unknown>[] = [];
  const sends: { address: string; auth: NonNullable<MemberAuth["current"]>; message: unknown }[] = [];
  let nextResult: (() => Promise<{ outcome: string }>) | null = null;
  let nextSendThrows = false;
  const routes = {
    resolveSession: async (address: string) => {
      resolveCountInEvent++;
      if (throwOnSecondResolve && resolveCountInEvent >= 3) {
        throwOnSecondResolve = false;
        throw new Error("simulated pre-send waitUntil failure");
      }
      if (address.includes('"team"') && teamHasOpenInteraction) {
        return {
          async *stream() {
            yield { type: "interaction.opened", scope: { turnId: "t-int" }, data: { interactionId: "int-card" } };
          },
        };
      }
      return undefined;
    },
    from: (address: string) => ({
      send: async (message: unknown, { auth }: { auth: NonNullable<MemberAuth["current"]> }) => {
        if (nextSendThrows) {
          nextSendThrows = false;
          throw new Error("simulated send failure");
        }
        sends.push({ address, auth, message });
        const resultFn = nextResult ?? (async () => ({ outcome: "completed" }));
        nextResult = null;
        return { result: resultFn };
      },
      respond: never,
      cancel: never,
    }),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as RouteHandlerArgs<SlackChannelState>;

  let seq = 0;
  const sendEvent = async (
    event: Record<string, unknown>,
    opts: { wait?: boolean; retry?: number } = {},
  ) => {
    resolveCountInEvent = 0;
    const body = eventBody(event, { event_id: randomUUID(), authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }] });
    assert.equal((await slackPostRoute.handler(slackRequest(body, { signedWith: secret, retry: opts.retry }), routes)).status, 200);
    if (opts.wait !== false) await Promise.all(pending.splice(0));
  };

  // 1. Internal member @Waka starts a thread and Waka posts a reply.
  const root = slackTs(Date.now() - 5_000, ++seq);
  await sendEvent({ type: "app_mention", user: "UINTERNAL", team: teamId, channel, channel_type: "channel", ts: root, text: "<@UBOT> track this order" });
  assert.equal(await hasInternalSlackMention(connection.id, channel, root), true);
  assert.equal(sends.length, 1);
  await recordWakaSlackPost(connection.id, channel, root, slackTs(Date.now() - 4_000, ++seq));

  // 2. While allowExternalPrompt is OFF: external reply triggers ZERO Slack API calls, ZERO notices, ZERO sends.
  apiCalls = 0;
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "any update?" });
  assert.equal(apiCalls, 0);
  assert.equal(sends.length, 1);
  assert.equal(notices.length, 0);
  assert.equal(posts.length, 0);

  // Turn on allowExternalPrompt (auto replies).
  await db.update(tables.slackChannelPolicy)
    .set({ allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "preview" })
    .where(and(eq(tables.slackChannelPolicy.organizationId, orgId), eq(tables.slackChannelPolicy.slackChannelId, channel)));

  // 3. External-only thread (no internal @Waka mention): ZERO Slack API calls and ignored.
  const extOnlyRoot = slackTs(Date.now() - 3_000, ++seq);
  await sendEvent({ type: "app_mention", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: extOnlyRoot, text: "<@UBOT> hi from partner" });
  assert.equal(await hasInternalSlackMention(connection.id, channel, extOnlyRoot), false);
  await recordWakaSlackPost(connection.id, channel, extOnlyRoot, slackTs(Date.now() - 2_000, ++seq));
  const sendsBeforeExtOnly = sends.length;
  apiCalls = 0;
  await sendEvent({ type: "message", user: "UEXT2", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: extOnlyRoot, text: "follow up without mention" });
  assert.equal(apiCalls, 0);
  assert.equal(sends.length, sendsBeforeExtOnly);
  assert.equal(notices.length, 0);

  // 4. Happy path on internal-mentioned thread: external reply runs with EXTERNAL_FOLLOW_GUIDANCE (instructs no_reply on small talk / side chat).
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "Hey @UEXT2 did you see the invoice?" });
  assert.equal(sends.length, sendsBeforeExtOnly + 1);
  const extFollowSend = sends.at(-1)!;
  assert.equal(extFollowSend.auth.attributes.slackFollow, "true");
  assert.equal(extFollowSend.auth.attributes.slackExternalSender, "true");
  assert.match(String(extFollowSend.message), /Call `no_reply` when external colleagues are chatting with each other/);

  // 5. Guest, bot, unknown user, edit, retry, paused workspace: ALL stay completely silent with 0 notices and 0 sends.
  const sendsBeforeIneligible = sends.length;
  await sendEvent({ type: "message", user: "UFOREIGNGUEST", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "guest reply" });
  await sendEvent({ type: "message", user: "UROBOT", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "bot reply" });
  await sendEvent({ type: "message", user: "UUNKNOWN", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "unknown reply" });
  apiCalls = 0;
  await sendEvent({
    type: "message", subtype: "message_changed", channel, channel_type: "channel",
    message: { user: "UEXT1", team: "TPARTNER", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "edited external reply" },
  });
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "retried reply" }, { retry: 1 });
  assert.equal(apiCalls, 0);
  assert.equal(sends.length, sendsBeforeIneligible);
  assert.equal(notices.length, 0);
  assert.equal(posts.length, 0);

  // 6. Thread-wide open approval: external "好的" is ignored (does not approve, does not trigger, does not replay after approval settles).
  await recordSlackThreadInteraction(connection.id, channel, root, "approval-1", "sess-internal", "turn-1");
  assert.equal(await hasSlackThreadInteraction(connection.id, channel, root), true);
  apiCalls = 0;
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "好的" });
  assert.equal(apiCalls, 0);
  assert.equal(sends.length, sendsBeforeIneligible);
  await clearSlackThreadInteraction(connection.id, channel, root, "approval-1");
  assert.equal(await hasSlackThreadInteraction(connection.id, channel, root), false);
  // Also verified via shared team session stream check even if DB marker is absent.
  teamHasOpenInteraction = true;
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "1" });
  assert.equal(sends.length, sendsBeforeIneligible);
  teamHasOpenInteraction = false;

  // 7. Concurrency & coalescing (including 3-person A -> B -> C chain inside ONE outer waitUntil AND file attachment preservation):
  //    - UEXT1 sends small talk ("hey") and holds lock while running;
  //    - UEXT1 sends a second message ("order #A123") -> same_holder steers immediately;
  //    - UEXT2 sends a file-share attachment while UEXT1 is running -> queued (does NOT run concurrently);
  //    - Once UEXT1 settles -> UEXT2 replays with its file attachment intact and holds run2Done;
  //    - While UEXT2 is running -> UEXT3 sends a message -> queued;
  //    - Outer waitUntil stays pending through B -> C until UEXT3 also completes!
  let resolveRun1!: (value: { outcome: string }) => void;
  const run1Done = new Promise<{ outcome: string }>(resolve => { resolveRun1 = resolve; });
  let resolveRun2!: (value: { outcome: string }) => void;
  const run2Done = new Promise<{ outcome: string }>(resolve => { resolveRun2 = resolve; });
  nextResult = () => run1Done;
  const sendsBeforeCoalesce = sends.length;
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "hey there" }, { wait: false });
  await t.waitFor(() => assert.equal(sends.length, sendsBeforeCoalesce + 1));
  assert.equal(sends.at(-1)!.auth.attributes.slackUserId, "UEXT1");

  // Same external sender steers right into active session.
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "order #A123" }, { wait: false });
  await t.waitFor(() => assert.equal(sends.length, sendsBeforeCoalesce + 2));
  assert.equal(sends.at(-1)!.auth.attributes.slackUserId, "UEXT1");

  // Keep the first run pending while awaiting each later webhook's actual queue write.
  let outerSettled = false;
  const outerWait = Promise.all(pending.splice(0)).then(() => { outerSettled = true; });
  // Different external sender arrives with a file_share attachment while UEXT1's run is still in progress -> coalesced, NOT concurrent.
  const queuedFileUrl = "https://files.slack.com/files-pri/TPARTNER-F99/invoice.png";
  await sendEvent({
    type: "message",
    subtype: "file_share",
    user: "UEXT2",
    team: "TPARTNER",
    channel,
    channel_type: "channel",
    ts: slackTs(Date.now(), ++seq),
    thread_ts: root,
    text: "Check this invoice screenshot",
    files: [{ id: "F99", name: "invoice.png", mimetype: "image/png", size: 8, url_private: queuedFileUrl }],
  });
  assert.equal(sends.length, sendsBeforeCoalesce + 2, "UEXT2 must wait until UEXT1's turn settles");

  nextResult = () => run2Done;
  resolveRun1({ outcome: "completed" });
  await t.waitFor(() => assert.equal(sends.length, sendsBeforeCoalesce + 3, "UEXT2's coalesced message must run once after UEXT1 finishes"));
  assert.equal(sends.at(-1)!.auth.attributes.slackUserId, "UEXT2");
  const replayedParts = sends.at(-1)!.message;
  assert.ok(Array.isArray(replayedParts), "queued external file_share must replay as multipart message with file attachment");
  assert.match(JSON.stringify(replayedParts), /Check this invoice screenshot/);
  assert.ok(
    replayedParts.some((part: { type?: string; filename?: string; data?: URL }) =>
      part.type === "file" && part.filename === "invoice.png" && String(part.data) === queuedFileUrl),
    "queued external file_share must preserve files on replay",
  );
  assert.equal(outerSettled, false, "outer waitUntil must remain pending while replayed UEXT2 is still running");

  // While UEXT2's replayed run is active, UEXT3 sends a message -> queued for the 3rd hop.
  await sendEvent({ type: "message", user: "UEXT3", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "And what about invoice #B456?" });
  assert.equal(sends.length, sendsBeforeCoalesce + 3, "UEXT3 must wait until UEXT2's replayed turn settles");

  // Settle UEXT2 -> UEXT3 runs and finishes inside the SAME outerWait!
  resolveRun2({ outcome: "completed" });
  await outerWait;
  assert.equal(outerSettled, true);
  assert.equal(sends.length, sendsBeforeCoalesce + 4, "UEXT3 must run in the 3-person A -> B -> C chain before outer waitUntil resolves");
  assert.equal(sends.at(-1)!.auth.attributes.slackUserId, "UEXT3");
  assert.match(String(sends.at(-1)!.message), /And what about invoice #B456\?/);

  // 8. Send error AND pre-send waitUntil error (e.g. failed attachment download) release the lock immediately so subsequent follow-ups are never stuck.
  nextSendThrows = true;
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "trigger failure" }).catch(() => undefined);
  const sendsAfterFail = sends.length;
  await sendEvent({ type: "message", user: "UEXT2", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "next question after failure" });
  assert.equal(sends.length, sendsAfterFail + 1);

  throwOnSecondResolve = true;
  await sendEvent({
    type: "message",
    user: "UEXT1",
    team: "TPARTNER",
    channel,
    channel_type: "channel",
    ts: slackTs(Date.now(), ++seq),
    thread_ts: root,
    text: "pre-send failure inside waitUntil",
  }).catch(() => undefined);
  assert.equal(throwOnSecondResolve, false, "test must actually trigger pre-send failure inside waitUntil");
  const sendsAfterPreSendFail = sends.length;
  await sendEvent({ type: "message", user: "UEXT3", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "question right after pre-send failure" });
  assert.equal(sends.length, sendsAfterPreSendFail + 1, "lock must be released immediately if a pre-send error occurs inside waitUntil");

  // 9. Expiry strictly 7 days from internal member's LAST @Waka mention (even when Waka posted 1 minute ago!), and !mute stops it.
  await db.execute(sql`
    UPDATE chat_state_cache SET expires_at = now() - interval '1 minute'
    WHERE key_prefix = 'openwaka:slack-internal-thread' AND cache_key = ${`${connection.id}:${channel}:${root}`}
  `);
  await recordWakaSlackPost(connection.id, channel, root, slackTs(Date.now(), ++seq));
  const sendsBeforeExpired = sends.length;
  apiCalls = 0;
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "after 7d internal mention expiry" });
  assert.equal(apiCalls, 0);
  assert.equal(sends.length, sendsBeforeExpired);

  // Refresh internal mention, then !mute -> stops external follow-up with 0 API calls.
  await recordInternalSlackMention(connection.id, channel, root, slackTs(Date.now(), ++seq));
  await muteSlackThread(connection.id, channel, root, slackTs(Date.now(), ++seq));
  apiCalls = 0;
  await sendEvent({ type: "message", user: "UEXT1", team: "TPARTNER", channel, channel_type: "channel", ts: slackTs(Date.now(), ++seq), thread_ts: root, text: "after mute" });
  assert.equal(apiCalls, 0);
  assert.equal(sends.length, sendsBeforeExpired);

  // 10. Cache cleanup covers all 3 new prefixes.
  const lockClaim = await claimExternalSlackFollow(connection.id, channel, root, { userId: "UEXT1", ts: slackTs(Date.now(), ++seq), text: "x", teamId });
  assert.equal(lockClaim.kind, "claimed");
  await recordSlackThreadInteraction(connection.id, channel, root, "cleanup-int", "sess-cleanup");
  await clearSlackSessionInteractions(connection.id, channel, root, "sess-cleanup");
  assert.equal(await hasSlackThreadInteraction(connection.id, channel, root), false);
  await releaseExternalSlackFollow(connection.id, channel, root, lockClaim.runId);
  await recordSlackThreadInteraction(connection.id, channel, root, "expired-int", "sess-exp", undefined, Date.now() - 25 * 60 * 60 * 1000);
  assert.ok((await pruneExpiredSlackThreadCache()) >= 1);
  const removedChannels = await clearSlackThreadCache(connection.id);
  assert.ok(removedChannels.includes(channel));
  assert.equal(await hasInternalSlackMention(connection.id, channel, root), false);
});
