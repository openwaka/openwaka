import {
  CHARGE_ROW_ID_PREFIX,
  createReminder,
  db,
  deleteOrganizationDatabaseRecords,
  deleteUserDatabaseRecords,
  ensureChat,
  grantManualCredits,
  QUIET_TASK_PREFIX,
  scheduleFromColumns,
  startGoal,
  webConversationThreadId,
  tables,
  TASK_SUMMARY_CHARGE_CHANNEL,
  TASK_SUMMARY_FAIL_PREFIX,
  TASK_SUMMARY_KEEP_PREFIX,
  TASK_SUMMARY_OPT_OUT_PREFIX,
  TASK_SUMMARY_STATE_PREFIX,
  webThreadId,
} from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import type { Schedule } from "@waka/db/reminder-schedule";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { readUsageBreakdown, readWorkSummary } from "../../lib/api/billing-usage";
import {
  fallbackRecommendation,
  summaryFitsBudget,
  type SummaryModelCaller,
} from "./task-summary-ai";
import {
  claimSummaryCheckSlot,
  readReminderWindowStats,
  isDeterministicFailure,
  isSummaryOptedOut,
  readFailureNoticeState,
  setSummaryOptOut,
  staggerWeekday,
  weeklySuggestionFor,
} from "../../lib/task-summaries";
import { scheduledDeliveryParts } from "./scheduled-result";
import { dispatchDueReminders } from "./scheduled-run";
import { slackWorkspace } from "./slack-room-fixture";
import {
  answerSummaryAction,
  runScheduledTaskSummaries,
  summaryTeamsForTick,
  SUMMARY_ACTIONS,
} from "./task-summaries";
import { loadWebChannel } from "./web-channel-fixture";

after(() => db.$client.end());

const DAY = 86_400_000;
const DAILY_9AM: Schedule = { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7] };

type PostedSlack = { channel: string; text: string; blocks?: Record<string, unknown>[] };

function mockSlackPosts(t: TestContext, opts: { refuse?: boolean; emoji?: Map<string, string[]> } = {}) {
  const posts: PostedSlack[] = [];
  const emails: { to: string[]; text: string }[] = [];
  const state = { invalidBlocks: false, attempts: 0, timeout: false, refuse: opts.refuse ?? false, emoji: opts.emoji ?? new Map<string, string[]>() };
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const raw = String(init?.body ?? "");
    const body = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (url.hostname === "api.resend.com") {
      emails.push(body);
      return Response.json({ id: "email" });
    }
    if (url.pathname.endsWith("/conversations.open")) return Response.json({ ok: true, channel: { id: "DCREATOR" } });
    if (url.pathname.endsWith("/chat.postMessage")) {
      state.attempts++;
      if (state.invalidBlocks && body.blocks) return Response.json({ ok: false, error: "invalid_blocks" });
      if (state.timeout) throw new DOMException("Request timed out", "TimeoutError");
      if (state.refuse) return Response.json({ ok: false, error: "channel_not_found" });
      posts.push({
        channel: String(body.channel),
        text: String(body.text ?? ""),
        blocks: typeof body.blocks === "string" ? JSON.parse(body.blocks) : body.blocks,
      });
      return Response.json({ ok: true, channel: "DCREATOR", ts: "1.1" });
    }
    if (url.pathname.endsWith("/reactions.get")) {
      return Response.json({ ok: true, message: { reactions: [{ name: "eyes", users: state.emoji.get(String(body.timestamp)) ?? ["UBOT"] }] } });
    }
    return fetch(input, init);
  });
  return { posts, state, emails };
}

async function seedOccurrence(input: {
  reminderId: string;
  organizationId: string;
  chatId: string;
  userId: string;
  scheduledAt: Date;
  status: "delivered" | "completed" | "failed" | "running";
  error?: string | null;
  usedTool?: boolean;
  costMicrosUsd?: number;
}) {
  const turnId = randomUUID();
  const segmentId = randomUUID();
  const occId = randomUUID();
  await db.insert(tables.message).values({
    id: turnId,
    turnId,
    organizationId: input.organizationId,
    chatId: input.chatId,
    role: "user",
    parts: [{
      type: "data-scheduled-trigger",
      data: {
        reminderId: input.reminderId,
        title: "Test task",
        instruction: "Run check",
        scheduledAt: input.scheduledAt.toISOString(),
        timeZone: "UTC",
        ...(input.usedTool ? { usedTool: true } : {}),
      },
    }],
    createdByUserId: input.userId,
    createdAt: input.scheduledAt,
  });
  const ts = `${Math.floor(input.scheduledAt.getTime() / 1000)}.000100`;
  await db.insert(tables.message).values({
    id: segmentId,
    turnId,
    organizationId: input.organizationId,
    chatId: input.chatId,
    role: "assistant",
    status: input.status === "failed" || input.status === "running" ? input.status : "done",
    error: input.status === "failed" ? (input.error ?? "model_error") : null,
    parts: input.status === "delivered" ? scheduledDeliveryParts(ts, "Report ready", []) : [],
    createdAt: input.scheduledAt,
    finishedAt: input.status === "running" ? null : input.scheduledAt,
  });
  await db.insert(tables.reminderOccurrence).values({
    id: occId,
    reminderId: input.reminderId,
    trigger: "schedule",
    status: "executed",
    scheduledAt: input.scheduledAt,
    executedAt: input.scheduledAt,
    messageId: turnId,
    createdAt: input.scheduledAt,
  });
  if (input.costMicrosUsd && input.costMicrosUsd > 0) {
    const anchorId = CHARGE_ROW_ID_PREFIX + turnId;
    await db.insert(tables.message).values({
      id: anchorId,
      turnId: anchorId,
      organizationId: input.organizationId,
      chatId: input.chatId,
      role: "user",
      parts: [],
      createdByUserId: input.userId,
      createdAt: input.scheduledAt,
    });
    await db.insert(tables.message).values({
      id: CHARGE_ROW_ID_PREFIX + randomUUID(),
      turnId: anchorId,
      organizationId: input.organizationId,
      chatId: input.chatId,
      role: "assistant",
      status: "done",
      parts: [],
      costMicrosUsd: input.costMicrosUsd,
      createdAt: input.scheduledAt,
      finishedAt: input.scheduledAt,
    });
  }
}

test("deterministic failure classifier allows target/permission errors and excludes credits and transient outages", () => {
  assert.equal(isDeterministicFailure("slack_channel_unavailable"), true);
  assert.equal(isDeterministicFailure("slack_send_failed is_archived"), true);
  assert.equal(isDeterministicFailure("slack_send_failed thread_deleted"), true);
  assert.equal(isDeterministicFailure("telegram_not_linked"), true);
  for (const transient of ["approval_required", "slack_external_paused", "slack_not_configured", "imessage_not_configured", "telegram_not_configured", "whatsapp_not_paired", "slack_task_audience_unavailable"]) {
    assert.equal(isDeterministicFailure(transient), false);
  }

  assert.equal(isDeterministicFailure("credits_exhausted"), false);
  assert.equal(isDeterministicFailure("low_balance_busy"), false);
  assert.equal(isDeterministicFailure("slack_unavailable"), false);
  assert.equal(isDeterministicFailure("model_error"), false);
  assert.equal(isDeterministicFailure("slack_send_failed http=502"), false);
  assert.equal(isDeterministicFailure(null), false);
});

test("first-week stagger spreads across Mon–Fri after 09:00 local time and enforces 7-day cadence", async (t) => {
  const { orgId, userId } = await slackWorkspace(t);
  const days = Array.from({ length: 250 }, (_, i) => staggerWeekday("team", "member-" + i));
  assert.deepEqual([...new Set(days)].sort(), [1, 2, 3, 4, 5]);
  const targetDay = staggerWeekday(orgId, userId);
  assert.ok(targetDay >= 1 && targetDay <= 5);

  // Pick a Monday (2026-10-05 is Monday, ISO weekday 1).
  const dayDate = (isoWeekday: number, hour: number) =>
    new Date(Date.UTC(2026, 9, 4 + isoWeekday, hour, 0, 0));

  // Wrong hour (08:00) on target weekday is rejected.
  assert.equal(await claimSummaryCheckSlot(orgId, userId, "UTC", dayDate(targetDay, 8)), false);
  // Wrong weekday (Saturday = 6) at 10:00 is rejected.
  assert.equal(await claimSummaryCheckSlot(orgId, userId, "UTC", dayDate(6, 10)), false);
  // Target weekday at 09:00 succeeds once, and concurrent/same-week retries fail.
  const first = dayDate(targetDay, 9);
  const claims = await Promise.all([
    claimSummaryCheckSlot(orgId, userId, "UTC", first),
    claimSummaryCheckSlot(orgId, userId, "UTC", first),
  ]);
  assert.deepEqual(claims.toSorted(), [false, true]);
  assert.equal(await claimSummaryCheckSlot(orgId, userId, "UTC", new Date(first.getTime() + 6 * DAY)), false);
  assert.equal(await claimSummaryCheckSlot(orgId, userId, "UTC", new Date(first.getTime() + 7 * DAY)), true);
});

test("a tick checks each eligible team once in parallel and bills and pauses only the pilot team", async t => {
  await loadWebChannel();
  const pilot = await slackWorkspace(t);
  const orgId = await makeTestOrg(), userId = await makeTestUser();
  const other = { orgId, userId, memberId: `m-${orgId}-${userId}` };
  const empty = await makeTestOrg();
  await makeTestMember(orgId, userId);
  t.after(async () => {
    await dropTestOrgs([orgId, empty]);
    await dropTestUsers([userId]);
  });
  Object.assign(process.env, { WAKA_BILLING: "1", WAKA_FLAG_TASK_SUMMARIES: pilot.orgId });
  const created = new Date("2026-09-01T00:00:00Z");
  const now = new Date("2026-09-08T10:00:00Z");
  async function seed({ orgId, userId, memberId }: typeof other, leaver: string) {
    await grantManualCredits(orgId, BigInt(5_000_000));
    const chat = await ensureChat({ organizationId: orgId, platform: "web", channelId: webThreadId(memberId), threadRootId: memberId, chatType: "p2p" });
    const opts = { organizationId: orgId, chatId: chat.id, visibility: "personal" as const, instruction: "Run a check", timeZone: "UTC", schedule: DAILY_9AM, now: created };
    const task = await createReminder({ ...opts, createdByUserId: userId, title: "Check " + orgId });
    const departed = await createReminder({ ...opts, createdByUserId: leaver, title: "Former member" });
    for (let day = 1; day <= 5; day++) {
      await seedOccurrence({ reminderId: task.id, organizationId: orgId, chatId: chat.id, userId,
        scheduledAt: new Date(created.getTime() + day * DAY), status: "failed", error: "slack_send_failed is_archived" });
    }
    return { task, departed };
  }
  const a = await seed(pilot, other.userId);
  const b = await seed(other, pilot.userId);
  const checked: string[] = [];
  let concurrent = 0, active = 0;
  const decisions = await summaryTeamsForTick(async id => {
    checked.push(id);
    if (id !== pilot.orgId && id !== other.orgId) return false;
    concurrent = Math.max(concurrent, ++active);
    await Promise.resolve();
    active--;
    return id === pilot.orgId;
  });
  assert.equal(concurrent, 2);
  assert.deepEqual(checked.filter(id => [pilot.orgId, other.orgId, empty].includes(id)).sort(), [pilot.orgId, other.orgId].sort());
  assert.deepEqual(decisions, new Set([pilot.orgId]));
  const summaryTeams = await summaryTeamsForTick();
  assert.deepEqual(summaryTeams, decisions);
  const prompts: string[] = [];
  const result = await runScheduledTaskSummaries({ summaryTeams, now, force: true, callModel: async ({ prompt }) => {
    prompts.push(prompt);
    return { text: JSON.stringify({ recommendations: { [a.task.id]: "Choose a new channel." } }),
      finishReason: "stop", costMicrosUsd: 5000, modelId: "test-fast", inputTokens: 80, outputTokens: 20, cachedInputTokens: 0 };
  } });
  assert.deepEqual(result, { departedPaused: 1, autoPausedFailing: 0, digestsSent: 1, aiCalls: 1 });
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0]!.includes(a.task.id) && !prompts[0]!.includes(b.task.id));
  for (const [workspace, item, enabled] of [[pilot, a, true], [other, b, false]] as const) {
    const { orgId: organizationId, userId } = workspace;
    const usage = await readUsageBreakdown({ organizationId, userId, role: "admin" }, "7d", null);
    assert.equal(usage.recentActivity.filter(row => row.kind === "summary").length, enabled ? 1 : 0);
    const left = await db.query.reminder.findFirst({ where: { id: item.departed.id } });
    assert.equal(left?.status, enabled ? "paused" : "active");
    assert.equal(left?.board?.taskPausedFor, enabled ? "creator_left" : undefined);
    assert.equal(Boolean(await readFailureNoticeState(item.task.id, now)), enabled);
    const claimed = await db.query.chatStateCache.findFirst({ where: { keyPrefix: TASK_SUMMARY_STATE_PREFIX, cacheKey: organizationId + ":" + userId } });
    assert.equal(Boolean(claimed), enabled);
  }
});

test("healthy recurring tasks trigger zero AI calls and zero notifications", async (t) => {
  const { orgId, userId, memberId } = await slackWorkspace(t);
  const { posts } = mockSlackPosts(t);
  const chat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const created = new Date("2026-09-01T00:00:00Z");
  const task = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Healthy check", instruction: "Check status", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });
  // Silent completed checks (monitors with nothing to report) are healthy.
  for (let d = 1; d <= 6; d++) {
    await seedOccurrence({ reminderId: task.id, organizationId: orgId, chatId: chat.id, userId, scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "completed" });
  }
  let modelCalls = 0;
  const res = await runScheduledTaskSummaries({
    now: new Date("2026-09-08T10:00:00Z"),
    force: true,
    scope: { organizationId: orgId, userId },
    callModel: async () => { modelCalls++; throw new Error("should not be called"); },
  });
  assert.deepEqual(res, { departedPaused: 0, autoPausedFailing: 0, digestsSent: 0, aiCalls: 0 });
  assert.equal(modelCalls, 0);
  assert.equal(posts.length, 0);
});

test("a healthy automation with large charges never triggers a summary or an AI call", async (t) => {
  const { orgId, userId, memberId } = await slackWorkspace(t);
  process.env.WAKA_BILLING = "1";
  await grantManualCredits(orgId, BigInt(5_000_000));
  const { posts } = mockSlackPosts(t);
  const chat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const created = new Date("2026-09-01T00:00:00Z");

  const task = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Heavy research", instruction: "Deep market scan", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });
  await seedOccurrence({
    reminderId: task.id, organizationId: orgId, chatId: chat.id, userId,
    scheduledAt: new Date("2026-09-06T09:00:00Z"), status: "completed", costMicrosUsd: 50_000_000,
  });
  let calls = 0;
  const result = await runScheduledTaskSummaries({
    now: new Date("2026-09-08T10:00:00Z"), force: true, scope: { organizationId: orgId, userId },
    callModel: async () => { calls++; throw new Error("unexpected recommendation"); },
  });
  assert.deepEqual(result, { departedPaused: 0, autoPausedFailing: 0, digestsSent: 0, aiCalls: 0 });
  assert.equal(calls, 0);
  assert.equal(posts.length, 0);
  assert.equal((await db.query.reminder.findFirst({ where: { id: task.id } }))!.status, "active");
});

test("bundled digest combines failing and unread tasks; bills team under task_summary; supports real weekly edit, pause, and 90d keep", async (t) => {
  const { orgId, userId, memberId } = await slackWorkspace(t);
  process.env.WAKA_BILLING = "1";
  await grantManualCredits(orgId, BigInt(5_000_000));
  const { posts } = mockSlackPosts(t);
  const chat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const created = new Date("2026-09-01T00:00:00Z");

  const failingTask = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Broken sync", instruction: "Post to archived channel", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });
  const weeklyTask = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Morning news", instruction: "Send news", timeZone: "UTC", schedule: DAILY_9AM, now: new Date("2026-08-20"),
  });
  const healthyTask = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Silent monitor", instruction: "Alert only on outage", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });

  const unread = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Daily digest", instruction: "Send a digest", timeZone: "UTC", schedule: DAILY_9AM, now: new Date("2026-08-20"),
  });
  await db.update(tables.reminder).set({ updatedAt: new Date("2026-08-20") }).where(eq(tables.reminder.id, unread.id));
  await db.update(tables.reminder).set({ updatedAt: new Date("2026-08-20") }).where(eq(tables.reminder.id, weeklyTask.id));
  for (let d = 2; d <= 6; d++) {
    await seedOccurrence({
      reminderId: weeklyTask.id, organizationId: orgId, chatId: chat.id, userId,
      scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "delivered", usedTool: true, costMicrosUsd: 10_000_000,
    });
    await seedOccurrence({
      reminderId: unread.id, organizationId: orgId, chatId: chat.id, userId,
      scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "delivered", usedTool: true,
    });
    await seedOccurrence({
      reminderId: failingTask.id, organizationId: orgId, chatId: chat.id, userId,
      scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "failed", error: "slack_channel_unavailable",
    });
  }
  await seedOccurrence({
    reminderId: healthyTask.id, organizationId: orgId, chatId: chat.id, userId,
    scheduledAt: new Date("2026-09-06T09:00:00Z"), status: "completed",
  });

  const now = new Date("2026-09-08T10:00:00Z");

  let capturedPrompt = "";
  const callModel: SummaryModelCaller = async ({ prompt }) => {
    capturedPrompt = prompt;
    return {
      text: JSON.stringify({
        recommendations: {
          [failingTask.id]: "Reconnect or pick an active channel, or pause it.",
          [weeklyTask.id]: "Switch to weekly Monday 09:00 to give readers time to catch up.",
          [unread.id]: "Pause to save credits.",
        },
      }),
      finishReason: "stop",
      costMicrosUsd: 5_000,
      modelId: "test-fast-model",
      inputTokens: 400,
      outputTokens: 60,
      cachedInputTokens: 0,
    };
  };

  const res = await runScheduledTaskSummaries({ now, force: true, scope: { organizationId: orgId, userId }, callModel });
  assert.deepEqual(res, { departedPaused: 0, autoPausedFailing: 0, digestsSent: 1, aiCalls: 1 });
  assert.equal(posts.length, 1, "one bundled Slack DM for all flagged tasks");
  assert.match(capturedPrompt, /Broken sync/);
  assert.match(capturedPrompt, /Morning news/);
  assert.doesNotMatch(capturedPrompt, /Silent monitor|credit|spend|costMicros/i);
  assert.doesNotMatch(JSON.stringify(posts[0]), /Silent monitor|credits|spending|costs/i);
  assert.match(posts[0]!.text, /No recent signs anyone reads this/);
  assert.match(posts[0]!.text, /Reconnect or pick an active channel/);
  assert.match(posts[0]!.text, /Switch to weekly Monday 09:00/);

  // Verify billing attribution on Usage page: appears under task_summary, does not inflate work requests.
  const actor = { organizationId: orgId, userId, role: "admin" };
  const usage = await readUsageBreakdown(actor, "30d", null);
  const summaryChannel = usage.byChannel.find((row) => row.channel === "task_summary");
  assert.equal(summaryChannel?.totalMicros, "5000");
  assert.ok(usage.recentActivity.some((row) => row.kind === "summary" && row.totalMicros === "5000"));
  const work = await readWorkSummary(orgId);
  assert.equal(work, null, "task_summary charge does not inflate user requests");

  // Verify Slack buttons: creator-only, real weekly schedule edit (not passOver), pause, and 90-day keep.
  const blocks = posts[0]!.blocks!;
  const weeklyActions = blocks.find((b) => b.block_id === `summary_actions:${weeklyTask.id}`) as { elements: { action_id: string; value: string }[] };
  const failingActions = blocks.find((b) => b.block_id === `summary_actions:${failingTask.id}`) as { elements: { action_id: string; value: string }[] };
  const weeklyBtn = weeklyActions.elements.find((e) => e.action_id === SUMMARY_ACTIONS.weekly)!;
  const pauseBtn = failingActions.elements.find((e) => e.action_id === SUMMARY_ACTIONS.pause)!;

  // Non-creator cannot click.
  assert.equal(await answerSummaryAction({ orgId, userId: randomUUID() }, SUMMARY_ACTIONS.weekly, weeklyBtn.value, blocks), null);

  // Clicking "Switch to Mon 09:00" performs a real schedule edit and keeps failingTask's buttons intact.
  const weeklyRes = await answerSummaryAction({ orgId, userId }, SUMMARY_ACTIONS.weekly, weeklyBtn.value, blocks);
  assert.ok(weeklyRes?.card);
  const reloadedWeekly = (await db.query.reminder.findFirst({ where: { id: weeklyTask.id } }))!;
  assert.deepEqual(scheduleFromColumns(reloadedWeekly), { kind: "weekly", weekdays: [1], minuteOfDay: 540 });
  assert.ok(weeklyRes.card.blocks.some((b) => b.block_id === `summary_actions:${failingTask.id}`), "other task's buttons stay interactive");

  // Clicking "Pause" pauses failingTask.
  const pauseRes = await answerSummaryAction({ orgId, userId }, SUMMARY_ACTIONS.pause, pauseBtn.value, weeklyRes.card.blocks);
  assert.ok(pauseRes?.card);
  assert.equal((await db.query.reminder.findFirst({ where: { id: failingTask.id } }))!.status, "paused");

  // Clicking "Keep (90d)" sets 90-day snooze so next summary skips it.
  const keepBtn = weeklyActions.elements.find((e) => e.action_id === SUMMARY_ACTIONS.keep)!;
  assert.ok((await answerSummaryAction({ orgId, userId }, SUMMARY_ACTIONS.keep, keepBtn.value, blocks))?.notice, "a previous version cannot change an edited task");
  const unreadActions = blocks.find(b => b.block_id === `summary_actions:${unread.id}`) as typeof weeklyActions;
  const unreadKeep = unreadActions.elements.find(e => e.action_id === SUMMARY_ACTIONS.keep)!;
  const keepRes = await answerSummaryAction({ orgId, userId }, SUMMARY_ACTIONS.keep, unreadKeep.value, blocks);
  assert.ok((await answerSummaryAction({ orgId, userId }, SUMMARY_ACTIONS.pause, unreadKeep.value, blocks))?.notice);
  assert.ok(keepRes?.card);
  const keepRow = await db.query.chatStateCache.findFirst({ where: { keyPrefix: TASK_SUMMARY_KEEP_PREFIX, cacheKey: unread.id } });
  assert.ok(keepRow?.expiresAt && keepRow.expiresAt.getTime() > Date.now() + 80 * DAY);
});

test("empty team credits or AI errors fall back to deterministic recommendations and still deliver the summary", async (t) => {
  const { orgId, userId, memberId } = await slackWorkspace(t);
  process.env.WAKA_BILLING = "1";
  // A rejected card must reuse the free recommendation in the same private chat.
  const { posts, emails, state } = mockSlackPosts(t);
  state.invalidBlocks = true;
  const chat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const created = new Date("2026-09-01T00:00:00Z");
  const task = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Broken report", instruction: "Send weekly update", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });
  for (let d = 2; d <= 6; d++) {
    await seedOccurrence({
      reminderId: task.id, organizationId: orgId, chatId: chat.id, userId,
      scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "failed", error: "slack_channel_unavailable",
    });
  }
  let modelCalls = 0;
  const res = await runScheduledTaskSummaries({
    now: new Date("2026-09-08T10:00:00Z"),
    force: true,
    scope: { organizationId: orgId, userId },
    callModel: async () => { modelCalls++; throw new Error("should not call model when out of credits"); },
  });
  assert.deepEqual(res, { departedPaused: 0, autoPausedFailing: 0, digestsSent: 1, aiCalls: 0 });
  assert.equal(modelCalls, 0);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.text, /Check the broken channel or app connection/);
  assert.equal(state.attempts, 2);
  assert.equal(posts[0]!.channel, "DCREATOR");
  assert.equal(posts[0]!.blocks, undefined);
  assert.match(posts[0]!.text, /Broken report/);
  assert.match(posts[0]!.text, /\/account\?org=.*#task-summaries/);
  assert.equal(emails.length, 0);

  // Verify fallbackRecommendation helper in zh too.
  assert.match(
    fallbackRecommendation({
      id: task.id, title: task.title, instruction: task.instruction, flags: ["failing"],
      windowRuns: 5, deliveredRuns: 0, failedRuns: 5, deterministicFailStreak: 5,
      latestFailureReason: "slack_channel_unavailable", weeklyLabel: null,
    }, "zh"),
    /检查目标频道/,
  );
});

test("a rejected Slack DM falls back to private web and verified email, including the pause notice", async t => {
  await loadWebChannel();
  const { orgId, userId, memberId } = await slackWorkspace(t);
  Object.assign(process.env, { RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example" });
  const { posts, emails } = mockSlackPosts(t, { refuse: true });
  const chat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const created = new Date("2026-09-01T00:00:00Z");
  const task = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Broken destination", instruction: "Post report", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });
  await db.update(tables.reminder).set({ updatedAt: created }).where(eq(tables.reminder.id, task.id));
  for (let d = 2; d <= 6; d++) {
    await seedOccurrence({
      reminderId: task.id, organizationId: orgId, chatId: chat.id, userId,
      scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "failed", error: "slack_send_failed token_revoked",
    });
  }
  let calls = 0;
  const check = (day: string) => runScheduledTaskSummaries({
    now: new Date(`2026-09-${day}T10:00:00Z`), force: true, scope: { organizationId: orgId, userId },
    callModel: async () => {
      calls++;
      return { text: JSON.stringify({ recommendations: { [task.id]: "Reconnect Slack." } }),
        finishReason: "stop", costMicrosUsd: 0, modelId: "fast", inputTokens: 10, outputTokens: 10, cachedInputTokens: 0 };
    },
  });
  const inbox = async () => (await db.query.chatStateLists.findMany({ columns: { listKey: true, value: true } }))
    .filter(row => row.listKey.includes(memberId)).map(row => row.value);
  assert.equal((await check("08")).digestsSent, 1);
  assert.equal(calls, 1);
  assert.equal(posts.length, 0);
  assert.equal((await inbox()).length, 1);
  assert.match((await inbox())[0]!, /Broken destination/);
  assert.equal(emails.length, 1);
  assert.equal(emails[0]!.to[0], userId + "@example.test");
  assert.match(emails[0]!.text, /Reconnect Slack/);
  assert.doesNotMatch(emails[0]!.text, /credits|spending|costs/i);
  assert.doesNotMatch((await inbox())[0]!, /credits|spending|costs/i);
  assert.equal((await readFailureNoticeState(task.id, new Date("2026-09-08T10:00:00Z")))?.notices.length, 1);
  await check("15");
  assert.equal((await check("22")).autoPausedFailing, 1);
  assert.equal(calls, 2);
  assert.match((await inbox()).join(" "), /was paused automatically/);
  assert.match(emails[2]!.text, /was paused automatically/);
});

test("deterministic failure auto-pause requires 5 consecutive deterministic failures and 2 delivered notices over 14 days, and excludes credits_exhausted", async (t) => {
  const { orgId, userId, memberId } = await slackWorkspace(t);
  const { posts, state } = mockSlackPosts(t);
  const chat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const created = new Date("2026-09-01T00:00:00Z");

  const broken = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Archived target", instruction: "Post report", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });
  const outOfCredits = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Credit blocked", instruction: "Post report", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });
  await db.update(tables.reminder).set({ updatedAt: created }).where(eq(tables.reminder.id, broken.id));
  for (let d = 2; d <= 6; d++) {
    await seedOccurrence({
      reminderId: broken.id, organizationId: orgId, chatId: chat.id, userId,
      scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "failed", error: "slack_send_failed is_archived",
    });
    await seedOccurrence({
      reminderId: outOfCredits.id, organizationId: orgId, chatId: chat.id, userId,
      scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "failed", error: "credits_exhausted",
    });
  }

  const fakeModel: SummaryModelCaller = async () => ({
    text: JSON.stringify({ recommendations: { [broken.id]: "Fix the archived channel or pause." } }),
    finishReason: "stop", costMicrosUsd: 0, modelId: "fast", inputTokens: 10, outputTokens: 10, cachedInputTokens: 0,
  });

  // Uncertain delivery must not cause a duplicate or a confirmed warning.
  state.timeout = true;
  await runScheduledTaskSummaries({ now: new Date("2026-09-07T10:00:00Z"), force: true, scope: { organizationId: orgId, userId }, callModel: fakeModel });
  assert.equal(await readFailureNoticeState(broken.id, new Date("2026-09-07T10:00:00Z")), null);
  assert.equal(state.attempts, 1, "an ambiguous timeout never retries as a text post");

  // Notice #1 delivered on Day 8.
  state.timeout = false;
  await runScheduledTaskSummaries({ now: new Date("2026-09-08T10:00:00Z"), force: true, scope: { organizationId: orgId, userId }, callModel: fakeModel });
  assert.equal((await readFailureNoticeState(broken.id, new Date("2026-09-08T10:00:00Z")))?.notices.length, 1);
  assert.doesNotMatch(posts[0]!.text, /Credit blocked/, "credits_exhausted is excluded");

  // The scheduler dispatched today's run just before the check. No outcome yet.
  await seedOccurrence({
    reminderId: broken.id, organizationId: orgId, chatId: chat.id, userId,
    scheduledAt: new Date("2026-09-15T09:00:00Z"), status: "running",
  });
  const current = (await readReminderWindowStats([broken.id], created, new Date("2026-09-15T10:00:00Z"))).get(broken.id)!;
  assert.equal(current.deterministicFailStreak, 5);
  assert.equal(current.windowRuns, 5);
  assert.equal(current.latestNonFailedAt, null);

  // Notice #2 delivered on Day 15 (only 7 days elapsed — not auto-paused yet).
  await runScheduledTaskSummaries({ now: new Date("2026-09-15T10:00:00Z"), force: true, scope: { organizationId: orgId, userId }, callModel: fakeModel });
  assert.equal((await readFailureNoticeState(broken.id, new Date("2026-09-15T10:00:00Z")))?.notices.length, 2);
  assert.equal((await db.query.reminder.findFirst({ where: { id: broken.id } }))!.status, "active");

  // Day 22 (14 days after Notice #1 + 2 delivered notices) → auto-paused!
  const pauseRes = await runScheduledTaskSummaries({ now: new Date("2026-09-22T10:00:00Z"), force: true, scope: { organizationId: orgId, userId }, callModel: fakeModel });
  assert.equal(pauseRes.autoPausedFailing, 1);
  const paused = await db.query.reminder.findFirst({ where: { id: broken.id } });
  assert.deepEqual([paused!.status, paused!.board?.taskPausedFor], ["paused", "delivery_failed"]);
  assert.equal((await db.query.reminder.findFirst({ where: { id: outOfCredits.id } }))!.status, "active");
  assert.match(posts.at(-1)!.text, /was paused automatically after repeated failures/);
});

test("creator leaving pauses personal tasks silently and pauses team tasks with an admin notice", async (t) => {
  await loadWebChannel();
  const { orgId, userId: adminId, memberId: adminMemberId } = await slackWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminMemberId));
  const { posts } = mockSlackPosts(t);

  // Add a second member who creates both a personal and a team task, then leaves.
  const leaverId = randomUUID();
  const leaverMemberId = randomUUID();
  await db.insert(tables.user).values({ id: leaverId, name: "Leaver", email: `leaver-${leaverId}@example.org`, emailVerified: true });
  await db.insert(tables.member).values({ id: leaverMemberId, organizationId: orgId, userId: leaverId, role: "member" });
  const personalChat = await ensureChat({ organizationId: orgId, platform: "web", channelId: webThreadId(leaverMemberId), threadRootId: leaverMemberId, chatType: "p2p" });
  const teamChat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CTEAM", threadRootId: leaverMemberId, chatType: "group" });

  const created = new Date("2026-09-01T00:00:00Z");
  const personalTask = await createReminder({
    organizationId: orgId, createdByUserId: leaverId, chatId: personalChat.id, visibility: "personal",
    title: "Secret personal notes", instruction: "Private diary", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });
  const teamTask = await createReminder({
    organizationId: orgId, createdByUserId: leaverId, chatId: teamChat.id, visibility: "org",
    title: "Weekly sales board", instruction: "Share sales numbers", timeZone: "UTC", schedule: DAILY_9AM, now: created,
  });

  const goal = await startGoal({
    app: "web", organizationId: orgId, userId: leaverId, memberId: leaverMemberId,
    threadId: webConversationThreadId(leaverMemberId, "goal-" + randomUUID()),
  }, { title: "Orders", instruction: "Count orders", plan: ["Count"], capMicros: BigInt(1000) });

  // Member leaves the team.
  await db.delete(tables.member).where(eq(tables.member.id, leaverMemberId));

  // A minute can find both due and future tasks. Crossing the usual 50-row
  // boundary must not produce a second notification or expose personal titles.
  for (let i = 1; i <= 51; i++) {
    await createReminder({
      organizationId: orgId, createdByUserId: leaverId, chatId: teamChat.id, visibility: "org",
      title: "Report " + i, instruction: "Check", timeZone: "UTC", schedule: DAILY_9AM, now: created,
    });
  }
  const now = new Date("2026-09-01T09:00:05Z");
  const departedIds: string[] = [];
  const summaryTeams = new Set([orgId]);
  await dispatchDueReminders(async () => { throw new Error("should not dispatch"); }, now, {
    reminderIds: [personalTask.id, teamTask.id], summaryTeams, departedIds,
  });
  const due = await db.query.reminder.findFirst({ where: { id: personalTask.id } });
  assert.deepEqual([due!.status, due!.board?.taskPausedFor], ["paused", "creator_left"]);
  assert.equal((await db.query.reminder.findFirst({ where: { id: teamTask.id } }))!.status, "paused");
  assert.equal(posts.length, 0);
  const combined = await runScheduledTaskSummaries({ now, summaryTeams, departedIds });
  assert.equal(combined.departedPaused, 51);
  const untouched = await db.query.reminder.findFirst({ where: { id: goal.id } });
  assert.deepEqual([untouched?.status, untouched?.board], ["active", goal.board]);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.text, /52 team automations/);
  assert.match(posts[0]!.text, /Weekly sales board/);
  assert.match(posts[0]!.text, /create new automations/);
  assert.doesNotMatch(posts[0]!.text, /Secret personal notes|Private diary/);
  await runScheduledTaskSummaries({ now, summaryTeams, departedIds });
  assert.equal(posts.length, 1, "a repeated tick cannot notify again");

  // Confirm adminId is untouched and sweep handles another departed team task before its due slot too.
  assert.ok(adminId);
  const teamTask2 = await createReminder({
    organizationId: orgId, createdByUserId: leaverId, chatId: teamChat.id, visibility: "org",
    title: "Ops digest", instruction: "Share ops", timeZone: "UTC", schedule: DAILY_9AM, now: new Date("2026-09-10T00:00:00Z"),
  });
  const sweep = await runScheduledTaskSummaries({ now: new Date("2026-09-01T10:00:00Z"), summaryTeams: new Set([orgId]) });
  assert.ok(sweep.departedPaused >= 1);
  assert.equal((await db.query.reminder.findFirst({ where: { id: teamTask2.id } }))!.status, "paused");
  assert.equal(posts.length, 2);
  assert.match(posts[1]!.text, /Ops digest/);
});

test("opt-out suppresses summaries and account/org deletion cleans up all summary cache state", async (t) => {
  const { orgId, userId, memberId } = await slackWorkspace(t);
  const { posts } = mockSlackPosts(t);
  const chat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const task = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title: "Broken task", instruction: "Run", timeZone: "UTC", schedule: DAILY_9AM, now: new Date("2026-09-01T00:00:00Z"),
  });
  for (let d = 2; d <= 6; d++) {
    await seedOccurrence({
      reminderId: task.id, organizationId: orgId, chatId: chat.id, userId,
      scheduledAt: new Date(`2026-09-0${d}T09:00:00Z`), status: "failed", error: "slack_channel_unavailable",
    });
  }

  assert.equal(await isSummaryOptedOut(userId), false);
  await setSummaryOptOut(userId, true);
  assert.equal(await isSummaryOptedOut(userId), true);

  const res = await runScheduledTaskSummaries({
    now: new Date("2026-09-08T10:00:00Z"),
    force: true,
    scope: { organizationId: orgId, userId },
    callModel: async () => { throw new Error("should not call model when opted out"); },
  });
  assert.equal(res.digestsSent, 0);
  assert.equal(posts.length, 0);

  // Seed cache rows and verify org + user deletion cleans them up cleanly.
  await db.insert(tables.chatStateCache).values([
    { keyPrefix: TASK_SUMMARY_STATE_PREFIX, cacheKey: `${orgId}:${userId}`, value: "{}" },
    { keyPrefix: TASK_SUMMARY_FAIL_PREFIX, cacheKey: task.id, value: "{}" },
    { keyPrefix: TASK_SUMMARY_KEEP_PREFIX, cacheKey: task.id, value: "{}" },
    { keyPrefix: QUIET_TASK_PREFIX, cacheKey: task.id, value: new Date().toISOString() },
  ]).onConflictDoNothing();

  await deleteOrganizationDatabaseRecords(orgId, { memberIds: [memberId], waUserIds: [], slackPlaceholderUserIds: [] });
  await deleteUserDatabaseRecords({ userId, email: `u-${userId}@example.org`, waUserIds: [], keptMemberships: [] });

  const leftover = await db.query.chatStateCache.findMany({
    where: {
      keyPrefix: { in: [TASK_SUMMARY_STATE_PREFIX, TASK_SUMMARY_FAIL_PREFIX, TASK_SUMMARY_KEEP_PREFIX, TASK_SUMMARY_OPT_OUT_PREFIX] },
      cacheKey: { in: [`${orgId}:${userId}`, task.id, userId] },
    },
  });
  assert.deepEqual(leftover, []);
  assert.equal(TASK_SUMMARY_CHARGE_CHANNEL, "billing:task-summary");
  assert.deepEqual(weeklySuggestionFor(DAILY_9AM, "UTC"), { weekday: 1, minuteOfDay: 540 });
  assert.equal(weeklySuggestionFor({ kind: "weekly", weekdays: [3], minuteOfDay: 540 }, "UTC"), null);
});

test("summary preflight includes markup, available credit and the deployment's credit value", t => {
  const before = { ...process.env };
  t.after(() => { process.env = before; });
  process.env.WAKA_CREDIT_MARKUP = "2";
  process.env.WAKA_CREDIT_USD = "0.00125";
  const pricing = { input: "0.000001", output: "0.000005" };
  const cap = BigInt(20000);
  assert.equal(summaryFitsBudget(pricing, 3000, cap), true);
  assert.equal(summaryFitsBudget(pricing, 3000, BigInt(5000)), false);
  assert.equal(summaryFitsBudget(pricing, 10000, cap), false);
  assert.equal(summaryFitsBudget({ ...pricing, cacheCreationInputTokens: "0.000010" }, 3000, cap), false);
  assert.equal(summaryFitsBudget(undefined, 3000, cap), false);
});

test("a frequent task counts the full week and cannot displace another task's failures", async t => {
  const { orgId, userId, memberId } = await slackWorkspace(t);
  const chat = await ensureChat({ organizationId: orgId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const from = new Date("2026-09-01T00:00:00Z");
  const to = new Date(from.getTime() + 7 * DAY);
  const create = (title: string) => createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: "org",
    title, instruction: "Check", timeZone: "UTC", schedule: DAILY_9AM, now: from });
  const [frequent, other] = await Promise.all([create("Hourly"), create("Daily")]);
  for (const [task, count] of [[frequent, 168], [other, 5]] as const) {
    await db.insert(tables.reminderOccurrence).values(Array.from({ length: count + 1 }, (_, i) => ({
      reminderId: task.id, scheduledAt: new Date(i === count ? to.getTime() : from.getTime() + i * 3600000),
      trigger: "schedule", status: "failed", error: i === count ? "credits_exhausted" : "telegram_not_linked",
    })));
  }
  const stats = await readReminderWindowStats([frequent.id, other.id], from, to);
  assert.equal(stats.get(frequent.id)?.windowRuns, 168);
  assert.equal(stats.get(other.id)?.deterministicFailStreak, 5);
});
