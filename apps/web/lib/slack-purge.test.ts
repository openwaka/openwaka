import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test, type TestContext } from "node:test";
import { CHARGE_ROW_ID_PREFIX, db, ensureChat, eveMemoryObjectKey, GOAL_PLAN_PREFIX, GOAL_START_PREFIX, requireRow, sealChannelSecret, setConnectionToolPolicy, SLACK_PURGE_PREFIX, tables, UNATTRIBUTED_CHARGE_CHANNEL } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { and, eq, like } from "drizzle-orm";

import { rememberSlackInviter } from "../agent/lib/slack-external-access";
import { SLACK_INVITER_PREFIX, hydrateSlackThreadCache, readSlackThreadCache, SLACK_REFUSAL_PREFIX } from "../agent/lib/slack-thread-cache";
import { DELETE } from "../app/api/orgs/[orgId]/channels/slack/route";
import { GET as install } from "../app/api/orgs/[orgId]/channels/slack/install/route";
import { GET as callback } from "../app/api/slack/oauth/callback/route";
import { setSessionResolverForTests } from "./auth/session-user";
import { invalidateSlackConnections, removeRevokedSlackConnection, slackConnectionForTeam } from "./slack-connection";
import { addBusinessDaysUtc, purgeDueSlackData, scheduleSlackDataPurge, SLACK_PURGE_BUSINESS_DAYS } from "./slack-purge";
import { clearWaitingApprovals, listWaitingApprovals, saveWaitingApproval } from "./waiting-approvals";

const base = "https://app.example.test";
const orgs: string[] = [];
const users: string[] = [];

before(() => {
  Object.assign(process.env, {
    CHANNEL_SECRET_KEY: "slack-purge-test-only-key", BETTER_AUTH_URL: base,
    SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: "secret", SLACK_SIGNING_SECRET: "signing",
  });
  delete process.env.WAKA_E2E_SLACK_ORIGIN;
});
after(async () => {
  setSessionResolverForTests();
  await dropTestOrgs(orgs);
  await dropTestUsers(users);
  await db.$client.end();
});

// Test files share a database. Markers from this past week are due before any other file's, so a purge here reaches only them.
const past = new Date("2020-03-02T10:00:00Z");
const workspaceId = () => "T" + randomUUID().replaceAll("-", "").toUpperCase();
const marker = (orgId: string, team: string) => db.query.chatStateCache.findFirst({ where: { keyPrefix: SLACK_PURGE_PREFIX, cacheKey: `${orgId}:${team}` } });

async function makeOrg() {
  const orgId = await makeTestOrg();
  const admin = await makeTestUser();
  orgs.push(orgId);
  users.push(admin);
  await db.insert(tables.member).values({ id: `m-${orgId}-${admin}`, organizationId: orgId, userId: admin, role: "admin" });
  return { orgId, admin, adminMember: `m-${orgId}-${admin}` };
}

async function connect(orgId: string, slackTeamId: string) {
  const [row] = await db.insert(tables.slackConnection).values({
    organizationId: orgId, slackTeamId, slackTeamName: "Workspace", appId: "AAPP", botUserId: "UBOT", botTokenSealed: sealChannelSecret("xoxb-" + slackTeamId),
  }).returning();
  invalidateSlackConnections();
  return requireRow(row);
}

/** What the workspace leaves in one team: a placeholder member, a room, a trigger, memory and scheduled tasks. */
async function seedWorkspace({ orgId, admin, adminMember }: Awaited<ReturnType<typeof makeOrg>>, team: string, blobs: MemoryBlobStore) {
  const userId = randomUUID();
  const email = `slack-${team.toLowerCase()}-${randomUUID().slice(0, 8)}@slack.invalid`;
  users.push(userId);
  await db.insert(tables.user).values({ id: userId, name: "Slack Person", email });
  await makeTestMember(orgId, userId);
  const memberId = `m-${orgId}-${userId}`;
  const room = `C${randomUUID().slice(0, 8).toUpperCase()}`;
  const triggerRoom = `C${randomUUID().slice(0, 8).toUpperCase()}`;
  const chat = (channelId: string, threadRootId: string, chatType: "p2p" | "group") => ensureChat({ organizationId: orgId, platform: "slack", channelId, chatType, threadRootId });
  const dm = await chat(`D${randomUUID().slice(0, 8).toUpperCase()}`, memberId, "p2p");
  const consoleChat = await chat(room, adminMember, "group");
  const [source] = await db.insert(tables.eventSource).values({
    organizationId: orgId, kind: "slack_channel", name: "Listener", ownerMemberId: adminMember, slackTeamId: team, slackChannelId: triggerRoom, slackEventTypes: ["message"],
  }).returning();
  const reminder = (values: Pick<typeof tables.reminder.$inferInsert, "chatId" | "visibility" | "createdByUserId">) => db.insert(tables.reminder).values({
    organizationId: orgId, title: "Task", instruction: "Do it", kind: "once", localStart: new Date("2030-01-01T10:00:00Z"), nextRunAt: new Date("2030-01-01T10:00:00Z"), timeZone: "UTC", ...values,
  }).returning().then(([row]) => requireRow(row));
  const personal = await reminder({ chatId: dm.id, visibility: "personal", createdByUserId: userId });
  const shared = await reminder({ chatId: consoleChat.id, visibility: "org", createdByUserId: admin });
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: orgId, email });
  await db.insert(tables.chatStateCache).values({ keyPrefix: "event-slack-access", cacheKey: `${orgId}:${team}:${triggerRoom}:${adminMember}`, value: "1", expiresAt: null });
  const [account] = await db.insert(tables.connection).values({
    organizationId: orgId, provider: "linear", status: "active", ownerMemberId: memberId, connectedByUserId: userId, remoteUserId: memberId, connectedAccountId: "account-" + userId,
    remoteProjectId: "project", providerConfigId: "config",
  }).returning();
  await setConnectionToolPolicy({ connectionId: account!.id, actionId: "linear.create_issue", mode: "off", updatedByUserId: userId });
  const memory = {
    room: eveMemoryObjectKey("channel", [orgId, "slack", team, room]),
    triggerRoom: eveMemoryObjectKey("channel", [orgId, "slack", team, triggerRoom]),
    person: eveMemoryObjectKey("personal", [orgId, memberId]),
  };
  const file = `${orgId}/member/${userId}/notes.md`;
  for (const key of [...Object.values(memory), file]) await blobs.objects().put(key, Buffer.from("note"));
  return { team, userId, memberId, email, dm, consoleChat, source: requireRow(source), personal, shared, memory, file };
}

const row = <T extends "chat" | "member" | "user" | "eventSource" | "reminder">(table: T, id: string) =>
  (db.query[table] as unknown as { findFirst: (query: object) => Promise<Record<string, unknown> | undefined> }).findFirst({ where: { id } });
const stored = async (blobs: MemoryBlobStore, key: string) => Boolean(await blobs.objects().head(key));

test("business days skip weekends in UTC and keep the time of day", () => {
  const add = (from: string, days = SLACK_PURGE_BUSINESS_DAYS) => addBusinessDaysUtc(new Date(from), days).toISOString();
  assert.equal(add("2027-03-01T09:30:15.250Z"), "2027-03-18T09:30:15.250Z", "Monday + 13 business days = Thursday of the third week");
  assert.equal(add("2027-03-05T23:59:59.000Z"), "2027-03-24T23:59:59.000Z", "Friday + 13 business days = Wednesday");
  for (const weekend of ["2027-03-06T12:00:00.000Z", "2027-03-07T12:00:00.000Z"]) assert.equal(add(weekend), "2027-03-24T12:00:00.000Z");
  assert.equal(add("2027-03-01T09:30:15.250Z", 14), "2027-03-19T09:30:15.250Z", "Monday + 14 business days = Friday of the third week");
  assert.equal(add("2027-03-05T12:00:00.000Z", 1), "2027-03-08T12:00:00.000Z");
  assert.equal(add("2027-03-05T12:00:00.000Z", 0), "2027-03-05T12:00:00.000Z");
  // The day of the week is read in UTC: this is already Saturday in Asia and still Friday here.
  assert.equal(add("2027-03-05T20:00:00.000Z", 1), "2027-03-08T20:00:00.000Z");
});

function slackApi(t: TestContext, team: string) {
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const operation = String(input).split("/").at(-1);
    if (operation === "oauth.v2.access") return Response.json({ ok: true, token_type: "bot", access_token: "xoxb-again", team: { id: team, name: "Workspace" }, bot_user_id: "UBOT", app_id: "AAPP" });
    return Response.json({ ok: true });
  });
}

async function reconnect(orgId: string, admin: string) {
  setSessionResolverForTests(async () => admin);
  const started = await install(new Request(`${base}/api/orgs/${orgId}/channels/slack/install`), { params: Promise.resolve({ orgId }) });
  const state = new URL(started.headers.get("location")!).searchParams.get("state")!;
  const finished = await callback(new Request(`${base}/api/slack/oauth/callback?${new URLSearchParams({ state, code: "code" })}`, {
    headers: { cookie: started.headers.get("set-cookie")!.split(";")[0]! },
  }));
  assert.equal(finished.headers.get("location"), `${base}/channels?slack=connected`);
}

for (const [name, disconnect] of [
  ["Slack removing the app", (connection: NonNullable<Awaited<ReturnType<typeof slackConnectionForTeam>>>) => removeRevokedSlackConnection(connection)],
  ["Disconnect in the console", async ({ organizationId }: { organizationId: string }, admin: string) => {
    setSessionResolverForTests(async () => admin);
    const response = await DELETE(new Request(`${base}/api/orgs/${organizationId}/channels/slack`, { method: "DELETE" }), { params: Promise.resolve({ orgId: organizationId }) });
    assert.equal(response.status, 200);
  }],
] as const) {
  test(`${name} clears live Slack state now, schedules the purge and is undone by reconnecting`, async t => {
    const { orgId, admin } = await makeOrg();
    const team = workspaceId();
    slackApi(t, team);
    await connect(orgId, team);
    const connection = await slackConnectionForTeam(team);
    assert.ok(connection);
    await db.insert(tables.slackChannelPolicy).values({ organizationId: orgId, slackTeamId: team, slackChannelId: "CPOLICY" });
    const ts = (Date.now() / 1000).toFixed(6);
    await hydrateSlackThreadCache(connection.id, "CTHREAD", ts, [{ ts, text: "hello" }], true);
    const inviter = () => db.query.chatStateCache.findFirst({ where: { keyPrefix: SLACK_INVITER_PREFIX, cacheKey: connection.id + ":CTHREAD" } });
    await rememberSlackInviter(connection.id, "CTHREAD", "UINVITER");
    assert.equal((await inviter())?.value, "UINVITER");
    const reviews = `openwaka:slack-review-turn:${orgId}`;
    await db.insert(tables.chatStateCache).values({ keyPrefix: reviews, cacheKey: "turn", value: JSON.stringify({ userId: admin }), expiresAt: new Date(Date.now() + 60_000) });
    t.after(() => clearWaitingApprovals({ orgId }));
    for (const channel of ["slack", "web"] as const) await saveWaitingApproval({ orgId, userId: admin, sessionId: randomUUID(), interactionId: "card",
      channel, title: "Send?", at: new Date().toISOString(), direct: true, room: null, url: null });

    const from = new Date();
    await disconnect(connection, admin);
    const to = new Date();
    assert.equal(await db.query.slackConnection.findFirst({ where: { organizationId: orgId } }), undefined);
    assert.equal(await db.$count(tables.slackChannelPolicy, eq(tables.slackChannelPolicy.organizationId, orgId)), 0);
    assert.equal(await readSlackThreadCache(connection.id, "CTHREAD", ts), null);
    assert.equal(await inviter(), undefined);
    assert.deepEqual((await listWaitingApprovals(orgId, admin)).map(card => card.channel), ["web"], "only Slack cards go");
    assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, reviews)), 0);
    const pending = requireRow(await marker(orgId, team));
    assert.ok(SLACK_PURGE_BUSINESS_DAYS <= 14);
    assert.ok(pending.expiresAt! >= addBusinessDaysUtc(from, SLACK_PURGE_BUSINESS_DAYS) && pending.expiresAt! <= addBusinessDaysUtc(to, SLACK_PURGE_BUSINESS_DAYS));
    const job = JSON.parse(pending.value);
    assert.deepEqual([job.organizationId, job.slackTeamId, job.purgeAt], [orgId, team, pending.expiresAt!.toISOString()]);
    assert.deepEqual(job.channelIds.sort(), ["CPOLICY", "CTHREAD"]);
    await purgeDueSlackData({ blobStore: null });
    assert.ok(await marker(orgId, team), "nothing is purged before it is due");

    await reconnect(orgId, admin);
    assert.equal(await marker(orgId, team), undefined);
  });
}

test("a due purge deletes the workspace's data and keeps other chats, real accounts and charges", async t => {
  const org = await makeOrg();
  const { orgId, admin, adminMember } = org;
  const team = workspaceId();
  const blobs = new MemoryBlobStore();
  const seeded = await seedWorkspace(org, team, blobs);
  // Cleanup of billed subscriptions is bounded even when the provider is offline.
  const subscriptions = Array.from({ length: 7 }, () => randomUUID());
  await db.insert(tables.eventSource).values(subscriptions.map(appSubscriptionId => ({
    organizationId: orgId, kind: "app" as const, name: "Issues", ownerMemberId: seeded.memberId, createdByUserId: seeded.userId,
    appTriggerId: "linear.on_issue_event", appTriggerConfig: {}, appSubscriptionId,
  })));
  t.mock.property(process, "env", { ...process.env, OOMOL_PROJECT_ID: orgId, OOMOL_PROJECT_API_KEY: "project-key",
    OOMOL_PERSONAL_API_KEY: "team-key", OOMOL_CONNECTOR_BASE_URL: "https://connector.test" });
  const attempted: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    attempted.push(input);
    return Response.json({}, { status: 503 });
  });
  const web = await ensureChat({ organizationId: orgId, platform: "web", channelId: `web:${adminMember}`, chatType: "p2p" });
  const whatsapp = await ensureChat({ organizationId: orgId, platform: "whatsapp", channelId: `whatsapp:${randomUUID()}`, chatType: "p2p" });
  const [question, anchor, charge] = [randomUUID(), CHARGE_ROW_ID_PREFIX + randomUUID(), CHARGE_ROW_ID_PREFIX + randomUUID()];
  await db.insert(tables.message).values([
    { id: question, organizationId: orgId, chatId: seeded.dm.id, role: "user", parts: [{ type: "text", text: "private" }], turnId: question, createdByUserId: seeded.userId },
    { id: anchor, organizationId: orgId, chatId: seeded.dm.id, role: "user", parts: [], turnId: anchor, createdByUserId: seeded.userId },
  ]);
  await db.insert(tables.message).values({ id: charge, organizationId: orgId, chatId: seeded.dm.id, role: "assistant", status: "done", parts: [], turnId: anchor, costMicrosUsd: 1234, finishedAt: new Date() });
  // A room that only outside people used has no chat. The marker still names it.
  const outside = eveMemoryObjectKey("channel", [orgId, "slack", team, "COUTSIDE"]);
  const kept = [eveMemoryObjectKey("organization", [orgId]), eveMemoryObjectKey("personal", [orgId, adminMember]), `${orgId}/member/${admin}/notes.md`, `${orgId}/team/report.md`];
  for (const key of [outside, ...kept]) await blobs.objects().put(key, Buffer.from("note"));
  await db.insert(tables.chatStateCache).values({ keyPrefix: SLACK_REFUSAL_PREFIX + orgId, cacheKey: randomUUID(), value: "1", expiresAt: null });
  await db.insert(tables.activityItem).values((["slack", "web"] as const).map(channel => ({
    id: randomUUID(), organizationId: orgId, userId: admin, kind: "approval" as const, title: "Post to #sales?", channel, outcome: "approved" as const, at: past,
  })));
  const [memoryTask] = await db.insert(tables.reminder).values({
    organizationId: orgId, chatId: seeded.consoleChat.id, title: "Memory", instruction: "Remember", kind: "interval", localStart: new Date("2030-01-01T10:00:00Z"), everyMinutes: 60,
    timeZone: "UTC", visibility: "org", executionMode: "memory",
  }).returning();
  const goals = await db.insert(tables.reminder).values((["active", "completed"] as const).map(status => ({
    organizationId: orgId, chatId: seeded.consoleChat.id, createdByUserId: admin, title: "Goal", instruction: "Done when booked", status,
    kind: "once" as const, localStart: new Date("2030-01-01T10:00:00Z"), timeZone: "UTC", visibility: "org" as const, contextMode: "conversation" as const, capMicros: BigInt(1000),
  }))).returning();
  // A goal in web chat keeps its records.
  const webGoal = requireRow((await db.insert(tables.reminder).values({
    organizationId: orgId, chatId: web.id, createdByUserId: admin, title: "Web goal", instruction: "Done when booked", kind: "once", localStart: new Date("2030-01-01T10:00:00Z"),
    timeZone: "UTC", visibility: "org", contextMode: "conversation", capMicros: BigInt(1000),
  }).returning())[0]).id;
  await db.insert(tables.chatStateCache).values([...goals.map(goal => goal.id), webGoal].flatMap(cacheKey => [
    { keyPrefix: GOAL_PLAN_PREFIX, cacheKey, value: '["Call the customer"]' }, { keyPrefix: GOAL_START_PREFIX, cacheKey, value: '{"turns":[],"earlier":[]}' },
  ]));
  const goalRecords = (id: string) => db.$count(tables.chatStateCache, eq(tables.chatStateCache.cacheKey, id));
  const { id: account } = requireRow((await db.insert(tables.connection).values({ organizationId: orgId, provider: "gmail", status: "active", connectedAccountId: "grant", remoteUserId: orgId }).returning())[0]);
  const consents = (reminderId: string) => db.$count(tables.reminderToolConsent, eq(tables.reminderToolConsent.reminderId, reminderId));
  const webTask = requireRow((await db.insert(tables.reminder).values({
    organizationId: orgId, chatId: web.id, createdByUserId: admin, title: "Web", instruction: "Do it", kind: "once", localStart: new Date("2030-01-01T10:00:00Z"), timeZone: "UTC", visibility: "org",
  }).returning())[0]).id;
  await db.insert(tables.reminderToolConsent).values([seeded.shared.id, webTask].map(reminderId => ({
    organizationId: orgId, reminderId, connectionId: account, connectedAccountId: "grant", actionId: "gmail.send_email", fixed: { to: "a@example.test" }, variable: ["body"], approvedByUserId: admin,
  })));
  const dueAt = await scheduleSlackDataPurge(orgId, team, db, past, ["COUTSIDE"]);

  assert.equal(await purgeDueSlackData({ now: new Date(dueAt.getTime() - 1), blobStore: blobs }), 0);
  assert.ok(await row("chat", seeded.dm.id));
  assert.equal(await purgeDueSlackData({ now: dueAt, blobStore: blobs }), 1);
  assert.equal(attempted.filter(url => url.includes("/trigger-subscriptions/")).length, 5);
  const pending = await db.query.chatStateCache.findMany({ where: { keyPrefix: "app-subscription-delete", value: orgId } });
  assert.deepEqual(pending.map(row => row.cacheKey).sort(), subscriptions.sort());

  assert.equal(await db.$count(tables.chat, and(eq(tables.chat.organizationId, orgId), eq(tables.chat.platform, "slack"))), 0);
  assert.equal(await db.query.message.findFirst({ where: { id: question } }), undefined);
  const billed = requireRow(await db.query.message.findFirst({ where: { id: charge } }));
  const home = await db.query.chat.findFirst({ where: { id: billed.chatId } });
  assert.deepEqual([billed.costMicrosUsd, home?.platform, home?.channelId], [1234, "web", UNATTRIBUTED_CHARGE_CHANNEL]);
  assert.equal((await db.query.message.findFirst({ where: { id: anchor } }))?.createdByUserId, null);

  assert.equal(await row("eventSource", seeded.source.id), undefined);
  assert.equal(await row("member", seeded.memberId), undefined);
  assert.equal(await row("user", seeded.userId), undefined);
  assert.equal(await db.$count(tables.slackAutoJoinBlock, eq(tables.slackAutoJoinBlock.organizationId, orgId)), 0);
  assert.equal(await db.$count(tables.chatStateCache, like(tables.chatStateCache.cacheKey, `${orgId}:%`)), 0, "trigger access and the marker");
  assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, SLACK_REFUSAL_PREFIX + orgId)), 0);
  assert.deepEqual((await db.select().from(tables.activityItem).where(eq(tables.activityItem.organizationId, orgId))).map(item => item.channel), ["web"], "answered Slack cards");
  assert.equal(await db.$count(tables.connection, and(eq(tables.connection.organizationId, orgId), eq(tables.connection.provider, "linear"))), 0, "personal connections go with their member");
  assert.equal(await db.$count(tables.serviceToolPolicy, eq(tables.serviceToolPolicy.organizationId, orgId)), 0, "and so do their tool settings");
  const [revocation] = await db.delete(tables.connectorRevocation).where(eq(tables.connectorRevocation.connectedAccountId, "account-" + seeded.userId)).returning();
  assert.ok(revocation, "the provider is told to revoke the member's personal connection");
  for (const { id } of [seeded.personal, requireRow(memoryTask), ...goals]) assert.equal(await row("reminder", id), undefined);
  assert.deepEqual(await Promise.all([...goals.map(goal => goal.id), webGoal].map(goalRecords)), [0, 0, 2], "the approved plan and the start of each goal in Slack");
  const shared = await row("reminder", seeded.shared.id);
  assert.deepEqual([shared?.status, shared?.chatId, shared?.nextRunAt], ["cancelled", null, null]);
  assert.deepEqual([await consents(seeded.shared.id), await consents(webTask)], [0, 1], "a cancelled task keeps no approved actions");
  for (const key of [...Object.values(seeded.memory), seeded.file, outside]) assert.equal(await stored(blobs, key), false, key);

  for (const key of kept) assert.equal(await stored(blobs, key), true, key);
  for (const chat of [web, whatsapp]) assert.ok(await row("chat", chat.id));
  assert.ok(await row("member", adminMember));
  assert.ok(await row("user", admin));
});

test("purging a replaced workspace leaves the connected one alone", async () => {
  const org = await makeOrg();
  const blobs = new MemoryBlobStore();
  const [before, now] = [await seedWorkspace(org, workspaceId(), blobs), await seedWorkspace(org, workspaceId(), blobs)];
  await connect(org.orgId, now.team);
  await db.insert(tables.slackChannelPolicy).values({ organizationId: org.orgId, slackTeamId: now.team, slackChannelId: "CNOW" });
  assert.equal(await purgeDueSlackData({ now: await scheduleSlackDataPurge(org.orgId, before.team, db, past), blobStore: blobs }), 1);

  assert.equal(await row("eventSource", before.source.id), undefined);
  assert.equal(await row("member", before.memberId), undefined);
  assert.equal(await row("user", before.userId), undefined);
  assert.equal(await row("chat", before.dm.id), undefined);
  for (const key of [...Object.values(before.memory), before.file]) assert.equal(await stored(blobs, key), false, key);

  for (const chat of [now.dm, now.consoleChat]) assert.ok(await row("chat", chat.id));
  assert.ok(await row("eventSource", now.source.id));
  assert.ok(await row("member", now.memberId));
  assert.equal((await row("reminder", now.shared.id))?.status, "active");
  assert.ok(await db.query.slackAutoJoinBlock.findFirst({ where: { organizationId: org.orgId, email: now.email } }));
  assert.equal(await db.$count(tables.slackChannelPolicy, eq(tables.slackChannelPolicy.organizationId, org.orgId)), 1);
  for (const key of [...Object.values(now.memory), now.file]) assert.equal(await stored(blobs, key), true, key);
});

test("two disconnected workspaces are purged when each is due, and the last purge deletes every Slack chat", async () => {
  const org = await makeOrg();
  const blobs = new MemoryBlobStore();
  const [first, second] = [await seedWorkspace(org, workspaceId(), blobs), await seedWorkspace(org, workspaceId(), blobs)];
  const firstDue = await scheduleSlackDataPurge(org.orgId, first.team, db, past);
  const secondDue = await scheduleSlackDataPurge(org.orgId, second.team, db, new Date("2020-03-11T10:00:00Z"));
  assert.equal(await purgeDueSlackData({ now: firstDue, blobStore: blobs }), 1);
  assert.equal(await row("member", first.memberId), undefined);
  assert.ok(await row("chat", second.dm.id), "reconnecting the second workspace must still find its chats");
  assert.ok(await marker(org.orgId, second.team));
  assert.equal(await purgeDueSlackData({ now: secondDue, blobStore: blobs }), 1);
  assert.equal(await db.$count(tables.chat, and(eq(tables.chat.organizationId, org.orgId), eq(tables.chat.platform, "slack"))), 0);
});

test("a storage configuration error keeps the purge retryable until the store is available", async t => {
  const org = await makeOrg();
  const blobs = new MemoryBlobStore();
  const seeded = await seedWorkspace(org, workspaceId(), blobs);
  const now = await scheduleSlackDataPurge(org.orgId, seeded.team, db, past);
  const errors = t.mock.method(console, "error", () => {});
  const env = process.env;
  try {
    process.env = { ...env, WAKA_S3_BUCKET_NAME: "test-bucket", WAKA_AWS_ROLE_ARN: "" };
    assert.equal(await purgeDueSlackData({ now }), 0);
  } finally {
    process.env = env;
  }
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /waka\.slack_purge\.failed/);
  assert.ok(await marker(org.orgId, seeded.team));
  assert.ok(await row("member", seeded.memberId));
  assert.equal(await purgeDueSlackData({ now, blobStore: blobs }), 1);
  assert.equal(await stored(blobs, seeded.file), false);
});

test("a storage failure keeps the marker for the next tick, and a reconnected workspace only loses its marker", async t => {
  const org = await makeOrg();
  const blobs = new MemoryBlobStore();
  const seeded = await seedWorkspace(org, workspaceId(), blobs);
  const due = await scheduleSlackDataPurge(org.orgId, seeded.team, db, past);
  const errors = t.mock.method(console, "error", () => {});
  const failing = t.mock.method(blobs.objects(), "deleteMany", async () => { throw new Error("offline"); });
  assert.equal(await purgeDueSlackData({ now: due, blobStore: blobs }), 0);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /waka\.slack_purge\.failed/);
  assert.ok(await marker(org.orgId, seeded.team));
  assert.ok(await row("chat", seeded.dm.id));
  failing.mock.restore();

  await connect(org.orgId, seeded.team);
  assert.equal(await purgeDueSlackData({ now: due, blobStore: blobs }), 1);
  assert.equal(await marker(org.orgId, seeded.team), undefined);
  assert.ok(await row("chat", seeded.dm.id));
  assert.ok(await row("member", seeded.memberId));
  assert.equal(await stored(blobs, seeded.memory.room), true);
});
