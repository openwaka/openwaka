import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { GOOGLE_COMMENTS, db, grantManualCredits, readCreditBalance, startEventRun, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { scheduledToolsContext } from "../../agent/lib/scheduled-tools-fixture";
import { slackWorkspace } from "../../agent/lib/slack-room-fixture";
import { recordAisaCallCharge, recordTurnCharge } from "../../agent/lib/turn-credits";
import { memberAuth } from "../../agent/lib/whatsapp-auth";
import { GET } from "../../app/api/orgs/[orgId]/billing/usage/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { type UsageBreakdown, readRunway, readUsageBreakdown, readWorkSummary } from "./billing-usage";

after(() => db.$client.end());

test("usage matches real model and data deductions and scopes all groups before aggregation", async t => {
  const team = await slackWorkspace(t);
  const { orgId, userId, memberId } = team;
  Object.assign(process.env, { WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1.25" });
  const admin = randomUUID();
  await makeTestUser(admin);
  t.after(() => dropTestUsers([admin]));
  await makeTestMember(orgId, admin);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  const owner = { ...team, userId: admin, memberId: `m-${orgId}-${admin}` };
  const get = async (caller: string | null, query = "", organizationId = orgId) => {
    setSessionResolverForTests(async () => caller);
    return GET(new Request("http://localhost/usage" + query), { params: Promise.resolve({ orgId: organizationId }) });
  };
  t.after(() => setSessionResolverForTests());
  const read = async (caller: string, range?: string): Promise<UsageBreakdown> => {
    const res = await get(caller, range ? "?range=" + range : "");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    return res.json();
  };

  assert.equal((await get(null)).status, 401);
  assert.equal((await get(randomUUID())).status, 404); // requireOrgMember hides the team's existence.
  for (const query of ["?range=", "?range=week", "?range=7d&range=90d"]) {
    const invalid = await get(admin, query);
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: "invalid_range" });
  }
  for (const query of ["?scope=", "?scope=team", "?scope=self&scope=self"]) {
    const invalid = await get(admin, query);
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: "invalid_scope" });
  }
  process.env.WAKA_BILLING = "0";
  const disabled = await get(admin);
  assert.equal(disabled.status, 404);
  assert.deepEqual(await disabled.json(), { error: "not_found" });
  process.env.WAKA_BILLING = "1";
  const sink = captureProductEvents(t);
  const empty = await read(userId);
  assert.equal(empty.daily.length, 30);
  assert.deepEqual(empty.totals, { totalMicros: "0", turnCount: 0 });
  const event = await sink.next();
  assert.equal(event.event, "waka_usage_read");
  assert.equal(event.distinct_id, userId);
  assert.deepEqual(ownProperties(event), { product: "waka", org_id: orgId, source: "web", range: "30d", scope: "self", outcome: "empty" });
  const secondTeam = await makeTestOrg();
  t.after(() => dropTestOrgs([secondTeam]));
  await makeTestMember(secondTeam, userId);
  for (const id of [orgId, secondTeam]) {
    assert.equal((await get(userId, "?range=7d", id)).status, 200);
    const repeat = await sink.next();
    assert.equal(repeat.properties.org_id, id);
    assert.equal(repeat.properties.range, "7d");
    assert.deepEqual(repeat.properties.$groups, { team: id });
  }
  assert.equal((await get(userId, "?range=bad")).status, 400);
  await sink.none();
  process.env.POSTHOG_KEY = "";

  await grantManualCredits(orgId, BigInt(1_000_000));
  const auth = { current: memberAuth("waka-web", team, { webThreadId: webThreadId(memberId) }) };
  const turn = { auth, sessionId: randomUUID(), turnId: "turn_0" };
  for (let i = 0; i < 2; i++) {
    await recordTurnCharge({ ...turn, chargeId: "model:first", costMicrosUsd: 82 });
    await recordAisaCallCharge({ ...turn, callId: "lookup", billedMicros: 3 });
  }
  async function schedule(workspace: typeof team, title: string, visibility: "org" | "personal", cost: number) {
    const { ctx, task } = await scheduledToolsContext(workspace, "web", visibility);
    await db.update(tables.reminder).set({ title }).where(eq(tables.reminder.id, task.id));
    const input = { auth: ctx.session.auth, sessionId: randomUUID(), turnId: "turn_0" };
    await recordTurnCharge({ ...input, chargeId: "model:scheduled", costMicrosUsd: cost });
    await recordAisaCallCharge({ ...input, callId: "scheduled", billedMicros: 4 });
    return task.id;
  }
  const privateId = await schedule(team, "Personal budget", "personal", 400);
  await schedule(team, "Private leads", "personal", 200);
  await schedule(owner, "Admin agenda", "personal", 100);
  await schedule(owner, "Team updates", "org", 800);
  assert.equal(await readCreditBalance(orgId), BigInt(1_000_000 - 2002));
  assert.equal((await readRunway(db, orgId, BigInt(1), new Date())).dailyMicros, "286");

  for (const range of ["7d", "30d", "90d", "cycle"]) {
    const report = await read(admin, range);
    assert.equal(report.scope, "team");
    assert.equal(report.effectiveRange, range === "cycle" ? "30d" : range);
    assert.equal(report.daily.length, parseInt(report.effectiveRange));
    assert.equal(report.daily.at(-1)?.date, report.to.slice(0, 10));
    assert.equal(report.daily[0].totalMicros, "0");
    assert.equal(report.daily.reduce((sum, day) => sum + Number(day.totalMicros), 0), 2002);
    assert.deepEqual(report.totals, { totalMicros: "2002", turnCount: 5 });
    assert.deepEqual(report.byMember.map(m => [m.userId, m.totalMicros, m.turnCount]), [
      [null, "1005", 1], [userId, "867", 3], [admin, "130", 1],
    ]);
    assert.deepEqual(report.byChannel, [
      { channel: "scheduled", totalMicros: "1895", turnCount: 4 }, { channel: "web", totalMicros: "107", turnCount: 1 },
    ]);
    assert.deepEqual(report.byTask.map(r => [r.title, r.runCount, r.totalMicros]), [
      ["Team updates", 1, "1005"], ["Private automations", 2, "760"], ["Admin agenda", 1, "130"],
    ]);
    assert.equal(report.byTask[1].reminderId, null);
    assert.ok(!JSON.stringify(report).includes(privateId));
    assert.doesNotMatch(JSON.stringify(report), /Personal budget|Private leads/);

    const self = await read(userId, range);
    assert.equal(self.scope, "self");
    assert.ok(!("byMember" in self));
    assert.deepEqual(self.totals, { totalMicros: "867", turnCount: 3 });
    assert.equal(self.daily.reduce((sum, day) => sum + Number(day.totalMicros), 0), 867);
    assert.deepEqual(self.byTask.map(task => task.title), ["Personal budget", "Private leads"]);
    assert.deepEqual(self.byChannel.map(row => row.totalMicros), ["760", "107"]);
    assert.doesNotMatch(JSON.stringify(self), /Admin agenda|Team updates/);
    assert.ok(!JSON.stringify(self).includes(admin));
  }
  // An admin's own usage has nothing of the team's.
  const own: UsageBreakdown = await (await get(admin, "?range=30d&scope=self")).json();
  assert.equal(own.scope, "self");
  assert.ok(!("byMember" in own));
  assert.equal(own.totals.totalMicros, "130");
  assert.deepEqual(own.byTask.map(task => task.title), ["Admin agenda"]);
  assert.ok(!JSON.stringify(own).includes(userId));
  // A single turn can have several charges, even on different calendar days.
  const older = await db.query.message.findFirst({ where: { organizationId: orgId, role: "assistant", costMicrosUsd: 82 } });
  assert.ok(older);
  await db.insert(tables.message).values([10, 45, 100].map(days => ({
    id: randomUUID(), organizationId: orgId, role: "assistant", status: "done", parts: [],
    chatId: older.chatId, turnId: older.turnId, costMicrosUsd: 100, createdAt: new Date(Date.now() - days * 86_400_000),
  })));
  assert.equal((await read(userId, "7d")).totals.totalMicros, "867");
  assert.equal((await read(userId, "30d")).totals.totalMicros, "992");
  assert.deepEqual((await read(userId, "90d")).totals, { totalMicros: "1117", turnCount: 3 });
  const start = new Date(Date.now() - 3600_000);
  await db.insert(tables.subscription).values({
    id: randomUUID(), referenceId: orgId, status: "active", plan: "Team", stripeSubscriptionId: randomUUID(),
    periodStart: start, periodEnd: new Date(Date.now() + 3600_000),
  });
  const cycle = await read(admin, "cycle");
  assert.equal(cycle.effectiveRange, "cycle");
  assert.equal(cycle.from, start.toISOString());
  assert.equal(cycle.totals.totalMicros, "2002");
  await sink.none();
});

test("models, active days, recent activity and working hours, without other members' private chats and tasks", async t => {
  Object.assign(process.env, { WAKA_CREDIT_MARKUP: "1", POSTHOG_KEY: "" });
  const orgId = await makeTestOrg();
  const [ana, ben] = [randomUUID(), randomUUID()];
  t.after(async () => {
    await dropTestOrgs([orgId]);
    await dropTestUsers([ana, ben]);
  });
  for (const id of [ana, ben]) {
    await makeTestUser(id);
    await makeTestMember(orgId, id);
  }
  // Seven hours behind UTC in July.
  await db.update(tables.user).set({ timeZone: "America/Los_Angeles" }).where(eq(tables.user.id, ana));
  const now = new Date("2026-07-15T18:00:00.000Z");
  const actor = (userId: string, role: string) => ({ organizationId: orgId, userId, role });

  const chat = async (platform: string, channelId: string, chatType: "p2p" | "group") => {
    const [row] = await db.insert(tables.chat).values({ organizationId: orgId, platform, channelId, chatType }).returning();
    return row!.id;
  };
  const web = (userId: string) => chat("web", webThreadId(`m-${orgId}-${userId}`), "p2p");
  const task = async (userId: string, chatId: string, title: string, visibility: "org" | "personal") => {
    const id = randomUUID();
    await db.insert(tables.reminder).values({
      id, organizationId: orgId, chatId, createdByUserId: userId, title, instruction: "SECRET instruction", visibility,
      kind: "once", timeZone: "UTC", localStart: now, updatedAt: now,
    });
    return id;
  };
  /** One run of 100 micros with two charges, of which the second names no model. */
  const run = async (chatId: string, userId: string, at: string, { model, reminderId }: { model?: string; reminderId?: string } = {}) => {
    const turnId = randomUUID();
    const createdAt = new Date(at);
    const row = { organizationId: orgId, chatId, turnId, createdAt };
    await db.insert(tables.message).values({ ...row, id: turnId, role: "user", parts: [{ type: "text", text: "SECRET message" }], createdByUserId: userId });
    await db.insert(tables.message).values([
      { ...row, id: randomUUID(), role: "assistant", status: "done", parts: [], costMicrosUsd: 90, ...model && { model, inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 } },
      { ...row, id: randomUUID(), role: "assistant", status: "done", parts: [], costMicrosUsd: 10, createdAt: new Date(createdAt.getTime() + 1_000) },
    ]);
    if (reminderId) await db.insert(tables.reminderOccurrence).values({ id: randomUUID(), reminderId, messageId: turnId, scheduledAt: createdAt, status: "executed" });
  };

  const [anaWeb, benWeb, benSlack, room] = [await web(ana), await web(ben), await chat("slack", "D" + randomUUID(), "p2p"), await chat("slack", "C" + randomUUID(), "group")];
  const benPrivate = await task(ben, benWeb, "SECRET forecast", "personal");
  const shared = await task(ben, benWeb, "Weekly report", "org");
  const SONNET = "anthropic/claude-sonnet-5.5";
  await run(anaWeb, ana, "2026-07-15T16:59:59.500Z", { model: SONNET }); // 09:59 for Ana, and the last charge is at 10:00.
  await run(anaWeb, ana, "2026-07-15T16:10:00Z", { model: SONNET });
  await run(room, ana, "2026-07-14T06:30:00Z", { model: SONNET }); // 23:30 the day before for Ana.
  await run(anaWeb, ana, "2026-06-20T16:00:00Z"); // Outside 7 days, inside the 30 days of working hours.
  await run(benSlack, ben, "2026-07-15T12:00:00Z");
  await run(benWeb, ben, "2026-07-15T11:00:00Z", { model: SONNET, reminderId: benPrivate });
  await run(benWeb, ben, "2026-07-15T10:00:00Z", { model: SONNET, reminderId: shared });

  const team = await readUsageBreakdown(actor(ana, "admin"), "7d", null, { now });
  assert.equal(team.scope, "team");
  assert.deepEqual(team.totals, { totalMicros: "600", turnCount: 6 });
  assert.equal(team.scheduledRuns, 2);
  assert.equal(team.activeDays, 2);
  assert.deepEqual(team.byModel.map(row => [row.model, row.totalMicros, row.turnCount]), [[SONNET, "450", 5], [null, "150", 6]]);
  assert.ok(team.byModel[0]!.name && team.byModel[0]!.name !== SONNET);
  assert.equal(team.byModel[1]!.name, null);
  assert.ok(!("whenYouWork" in team));
  const brief = (usage: UsageBreakdown) => usage.recentActivity.map(row => [row.kind, row.channel, row.private, row.title, row.href, row.turnCount]);
  assert.deepEqual(brief(team), [
    ["chat", "web", false, null, "/chat", 2],
    ["chat", "slack", true, null, null, 1],
    ["task", "web", true, null, null, 1],
    ["task", "web", false, "Weekly report", `/reminders/${shared}`, 1],
    ["chat", "slack", false, null, null, 1],
  ]);
  assert.equal(team.recentActivity[0]!.at, "2026-07-15T17:00:00.500Z");
  const json = JSON.stringify(team);
  assert.doesNotMatch(json, /SECRET/);
  for (const id of [benPrivate, benWeb, benSlack, `m-${orgId}-${ben}`]) assert.ok(!json.includes(id));

  // The same admin's own usage, and the hour each run started for them.
  const own = await readUsageBreakdown(actor(ana, "admin"), "7d", null, { now, self: true });
  assert.ok(own.scope === "self" && own.whenYouWork);
  assert.deepEqual(own.totals, { totalMicros: "300", turnCount: 3 });
  assert.equal(own.scheduledRuns, 0);
  assert.equal(own.whenYouWork.timeZone, "America/Los_Angeles");
  assert.equal(own.whenYouWork.hours.length, 24);
  assert.deepEqual(Object.entries(own.whenYouWork.hours).filter(([, runs]) => runs), [["9", 3], ["23", 1]]);
  assert.deepEqual(brief(own), [["chat", "web", false, null, "/chat", 2], ["chat", "slack", false, null, null, 1]]);

  // The owner sees their own titles and links. Scheduled runs are not working hours.
  const ben7 = await readUsageBreakdown(actor(ben, "member"), "7d", null, { now, self: true });
  assert.ok(ben7.scope === "self" && ben7.whenYouWork);
  assert.equal(ben7.whenYouWork.timeZone, "UTC");
  assert.deepEqual(Object.entries(ben7.whenYouWork.hours).filter(([, runs]) => runs), [["12", 1]]);
  assert.deepEqual(brief(ben7), [
    ["chat", "slack", false, null, null, 1],
    ["task", "web", false, "SECRET forecast", `/reminders/${benPrivate}`, 1],
    ["task", "web", false, "Weekly report", `/reminders/${shared}`, 1],
  ]);

  // Where others can read the answer, the owner's private chats and personal tasks are hidden too.
  const inRoom = await readUsageBreakdown(actor(ben, "member"), "7d", null, { now, sharedRoom: true });
  assert.doesNotMatch(JSON.stringify(inRoom), /SECRET/);
  assert.ok(!JSON.stringify(inRoom).includes(benPrivate));
  assert.deepEqual(inRoom.recentActivity.map(row => row.private), [true, true, false]);

  // Activity distinguishes tasks even when their names and links are hidden from the reader.
  const secondPrivate = await task(ben, benWeb, "SECRET agenda", "personal");
  await run(benWeb, ben, "2026-07-15T13:00:00Z", { reminderId: secondPrivate });
  const activity = await readUsageBreakdown(actor(ana, "admin"), "7d", null, { now });
  const hidden = activity.recentActivity.filter(row => row.kind === "task" && row.private);
  assert.deepEqual(hidden.map(row => [row.turnCount, row.title, row.href]), [[1, null, null], [1, null, null]]);
  assert.ok(!JSON.stringify(activity).includes(secondPrivate));
  assert.equal(activity.byTask.filter(row => !row.reminderId).length, 1);

  // The list stops at 30 rows, the latest first.
  for (let i = 0; i < 31; i++) await run(await chat("slack", "C" + randomUUID(), "group"), ana, new Date(now.getTime() - i * 60_000).toISOString());
  const { recentActivity } = await readUsageBreakdown(actor(ana, "admin"), "7d", null, { now });
  assert.equal(recentActivity.length, 30);
  assert.deepEqual(recentActivity.map(row => row.at), recentActivity.map(row => row.at).sort().reverse());

  // A credit alert tells admins what was done since credits were last added. An automation's owner did not send a request.
  assert.equal(await readWorkSummary(orgId, now), null);
  const added = (at: string) => db.insert(tables.creditGrant).values(
    { id: randomUUID(), organizationId: orgId, source: "manual", amountMicros: BigInt(1), remainingMicros: BigInt(1), createdAt: new Date(at) });
  await added("2026-06-01T00:00:00Z");
  await added("2026-07-14T12:00:00Z");
  const cam = randomUUID();
  t.after(() => dropTestUsers([cam]));
  await makeTestUser(cam);
  await makeTestMember(orgId, cam);
  await run(await web(cam), cam, "2026-07-15T14:00:00Z", { reminderId: await task(cam, benWeb, "SECRET digest", "personal") });
  // One published before, one since, and a site that never built.
  const docs = await db.insert(tables.doc).values([1, 2, 3].map(() => ({ organizationId: orgId, title: "SECRET plan" }))).returning();
  await db.insert(tables.docVersion).values([["2026-07-14T11:00:00Z", 1], ["2026-07-15T11:00:00Z", 1], ["2026-07-15T12:00:00Z", 2]].map(([at, number], i) => (
    { docId: docs[Math.min(i, 1)].id, number: Number(number), size: 1, sha256: "", sourceSha256: "", createdAt: new Date(at) })));
  assert.deepEqual(await readWorkSummary(orgId, now), { requests: 34, people: 2, docs: 1, automationRuns: 4 });
  // Too little to mention.
  await added("2026-07-15T17:55:00Z");
  assert.equal(await readWorkSummary(orgId, now), null);

  // A conversation about a job opens at its own address, for its member only.
  const job = randomUUID().replaceAll("-", "").slice(0, 24);
  for (const [who, at] of [[ana, "2026-07-15T17:59:59Z"], [ben, "2026-07-15T17:59:58Z"]] as const) {
    await run(await chat("web", webThreadId(`m-${orgId}-${who}`, job), "p2p"), who, at);
  }
  const jobs = await readUsageBreakdown(actor(ana, "admin"), "7d", null, { now });
  const theirs = jobs.recentActivity.filter(row => row.kind === "chat" && row.channel === "web" && row.at >= "2026-07-15T17:59:58");
  assert.deepEqual(theirs.map(row => [row.private, row.href]), [[false, "/chat?job=" + job], [true, null]]);
});

test("event run charges count as automation runs under their handler, with the same privacy as scheduled tasks", async t => {
  Object.assign(process.env, { WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1", POSTHOG_KEY: "" });
  const team = await slackWorkspace(t);
  const { orgId, userId: ben, memberId } = team;
  const ana = randomUUID();
  await makeTestUser(ana);
  t.after(() => dropTestUsers([ana]));
  await makeTestMember(orgId, ana);
  await grantManualCredits(orgId, BigInt(1_000_000));

  const handler = async (title: string, visibility: "org" | "personal", { goal, trigger }: { goal?: string; trigger?: string } = {}) => {
    const [source] = await db.insert(tables.eventSource).values({
      organizationId: orgId, name: title, createdByUserId: ben,
      ...trigger ? { kind: "app" as const, appTriggerId: trigger, appTriggerConfig: {} }
        : { kind: "webhook" as const, webhookAuthMode: "shared_token" as const, webhookSecretSealed: "sealed" },
    }).returning();
    const [row] = await db.insert(tables.eventHandler).values({
      organizationId: orgId, sourceId: source!.id, title, instruction: "SECRET instruction", visibility, createdByUserId: ben,
      ...goal && { reminderId: goal, match: {} },
    }).returning();
    return row!;
  };
  /** One charged event run. The dispatcher links it to its turn, unless `turn` is one that has already started. */
  const run = async (item: Awaited<ReturnType<typeof handler>>, costMicrosUsd: number, turn?: string) => {
    const [job] = await db.insert(tables.eventHandlerRun).values({
      organizationId: orgId, handlerId: item.id, sourceId: item.sourceId, status: "queued", turnMessageId: turn,
    }).returning();
    const started = turn ? { turnId: turn } : await startEventRun(job!.id);
    assert.ok(started && "turnId" in started);
    const identity = item.visibility === "personal" ? team : { orgId, userId: null, memberId: null };
    const auth = { current: memberAuth("waka-web", identity, {
      scheduledOccurrenceId: job!.id, scheduledTurnId: started.turnId, webThreadId: webThreadId(memberId),
      ..."segmentId" in started && { scheduledSegmentId: started.segmentId },
    }) };
    const input = { auth, sessionId: randomUUID(), turnId: "turn_0" };
    await recordTurnCharge({ ...input, chargeId: "model:first", costMicrosUsd });
    await recordAisaCallCharge({ ...input, callId: "lookup", billedMicros: 1 });
  };

  const leads = await handler("New lead alert", "org");
  const mail = await handler("SECRET mail sorter", "personal");
  await run(leads, 499);
  await run(leads, 299);
  await run(mail, 199);
  // A person asks for each of these in a comment, so they stay in web chat.
  await run(await handler("Google comments", "personal", { trigger: GOOGLE_COMMENTS }), 49, randomUUID());
  // A goal's handler wakes its reminder, and the reminder has the charge.
  const { task: goal } = await scheduledToolsContext(team, "web", "org");
  await db.update(tables.reminder).set({ title: "Win back customers" }).where(eq(tables.reminder.id, goal.id));
  const wake = await db.query.reminderOccurrence.findFirst({ where: { reminderId: goal.id }, columns: { messageId: true } });
  await run(await handler("Goal replies", "org", { goal: goal.id }), 99, wake!.messageId!);

  const actor = (userId: string, role: string) => ({ organizationId: orgId, userId, role });
  const tasks = (usage: UsageBreakdown) => usage.byTask.map(row => [row.handlerId ?? row.reminderId, row.title, row.visibility, row.totalMicros, row.runCount]);
  const activity = (usage: UsageBreakdown) => usage.recentActivity.map(row => [row.kind, row.private, row.title, row.totalMicros, row.turnCount])
    .toSorted((a, b) => Number(b[3]) - Number(a[3]));

  const admin = await readUsageBreakdown(actor(ana, "admin"), "7d", null);
  assert.deepEqual(admin.totals, { totalMicros: "1150", turnCount: 5 });
  assert.equal(admin.scheduledRuns, 4);
  assert.deepEqual(admin.byChannel, [{ channel: "scheduled", totalMicros: "1100", turnCount: 4 }, { channel: "web", totalMicros: "50", turnCount: 1 }]);
  assert.deepEqual(tasks(admin), [
    [leads.id, "New lead alert", "team", "800", 2], [null, "Private automations", "personal", "200", 1], [goal.id, "Win back customers", "team", "100", 1],
  ]);
  assert.deepEqual(activity(admin), [
    ["task", false, "New lead alert", "800", 2], ["task", true, null, "200", 1],
    ["task", false, "Win back customers", "100", 1], ["chat", true, null, "50", 1],
  ]);
  // A handler has no page to open.
  assert.equal(admin.recentActivity.find(row => row.title === "New lead alert")!.href, null);
  assert.doesNotMatch(JSON.stringify(admin), /SECRET/);
  assert.ok(!JSON.stringify(admin).includes(mail.id));

  // The owner sees the title of their own handler, except where others can read the answer.
  const own = await readUsageBreakdown(actor(ben, "member"), "7d", null, { self: true });
  assert.deepEqual(tasks(own), [[mail.id, "SECRET mail sorter", "personal", "200", 1]]);
  assert.equal(own.scheduledRuns, 1);
  assert.ok(own.scope === "self" && own.whenYouWork);
  // Only the request in a comment is the member's own work.
  assert.equal(own.whenYouWork.hours.reduce((sum, runs) => sum + runs, 0), 1);
  const inRoom = await readUsageBreakdown(actor(ben, "member"), "7d", null, { sharedRoom: true });
  assert.deepEqual(tasks(inRoom), [[null, "Private automations", "personal", "200", 1]]);
  assert.ok(!JSON.stringify(inRoom).includes(mail.id));

  for (let i = 0; i < 5; i++) await run(leads, 1);
  assert.deepEqual(await readWorkSummary(orgId), { requests: 1, people: 1, docs: 0, automationRuns: 9 });

  // Deleting a handler keeps its charges in the team's total, under the chat they were recorded in.
  await db.delete(tables.eventHandler).where(eq(tables.eventHandler.id, leads.id));
  const after = await readUsageBreakdown(actor(ana, "admin"), "7d", null);
  assert.equal(after.totals.totalMicros, "1160");
  assert.equal(after.scheduledRuns, 2);
});
