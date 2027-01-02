import {
  db,
  deleteNextStepActionsForOrg,
  deleteNextStepActionsForTeamsOrg,
  generateNextStepToken,
  hasOfferedNextStepSchedule,
  readActiveNextStepActionSet,
  readNextStepActionSet,
  retireActiveNextStepActions,
  saveNextStepActionSet,
  tables,
  updateNextStepScheduleState,
  webThreadId,
} from "@waka/db";
import { eq } from "drizzle-orm";
import { SessionNotActiveError } from "eve/sessions";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, test, type TestContext } from "node:test";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import nextStepHook from "../hooks/next-step-actions";
import { formatButtonConfirmedSummary, reminderTools } from "../tools/reminders";
import { inspectTurnForNextStep, parseNextStepOutput } from "./next-step";
import {
  dispatchNextStepClick,
  NEXT_STEP_ACTION_MEMBER_ATTR,
  NEXT_STEP_ACTION_ORG_ATTR,
  NEXT_STEP_ACTION_TOKEN_ATTR,
} from "./next-step-dispatch";
import { handleSlackNextStepAction, offerSlackNextStepActions } from "./slack-next-step";
import { nextStepTaskUrl, slackNextStepSettledMessage, teamsNextStepSettledCard } from "./next-step-notify";
import { handleTeamsNextStepInvoke, offerTeamsNextStepActions } from "./teams-next-step";
import { loadWebChannel } from "./web-channel-fixture";
import { memberAuth } from "./whatsapp-auth";

const orgId = randomUUID();
const userId = randomUUID();
const memberId = randomUUID();
const otherUserId = randomUUID();
const otherMemberId = randomUUID();
const member = { orgId, userId, memberId };
let web: Awaited<ReturnType<typeof loadWebChannel>>;

before(async () => {
  await db.insert(tables.organization).values({ id: orgId, name: "Actions Org", slug: `actions-${orgId.slice(0, 8)}`, timeZone: "Asia/Shanghai" });
  await db.insert(tables.user).values([
    { id: userId, name: "Ada", email: `ada-${userId.slice(0, 8)}@example.test`, emailVerified: true, locale: "zh", timeZone: "Asia/Shanghai" },
    { id: otherUserId, name: "Bob", email: `bob-${otherUserId.slice(0, 8)}@example.test`, emailVerified: true, locale: "en", timeZone: "UTC" },
  ]);
  await db.insert(tables.member).values([
    { id: memberId, organizationId: orgId, userId, role: "owner" },
    { id: otherMemberId, organizationId: orgId, userId: otherUserId, role: "member" },
  ]);
  setSessionResolverForTests(async () => userId);
  setActiveOrgResolverForTests(async () => orgId);
  web = await loadWebChannel();
});

after(async () => {
  setSessionResolverForTests();
  setActiveOrgResolverForTests();
  await deleteNextStepActionsForOrg(orgId);
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(eq(tables.user.id, userId));
  await db.delete(tables.user).where(eq(tables.user.id, otherUserId));
  await db.$client.end();
});

test("parseNextStepOutput enforces explicitSchedule, discards hallucinated unstated clock time, handles timezone & paid data", () => {
  const now = new Date("2026-12-28T06:18:00Z"); // 14:18 Asia/Shanghai -> rounds to 14:30
  const base = {
    allowSuggestion: true,
    allowActions: true,
    allowSchedule: true,
    usedPaidData: false,
    locale: "zh" as const,
    userTimeZone: "Asia/Shanghai",
    teamTimeZone: "Asia/Shanghai",
    minIntervalMinutes: 10,
    now,
  };

  // 1. Explicit cadence + explicit clock time + model echoed default tz -> showTimeZone false (user set own tz).
  const explicit = parseNextStepOutput(JSON.stringify({
    suggestion: "Setall，再查三家同行",
    actions: [
      { kind: "schedule", cadence: "weekly", weekdays: [1, 2, 3, 4, 5], time: "11:00", timeZone: "Asia/Shanghai", explicitSchedule: true, explicitClockTime: true, message: "Setall，按每个工作日 11:00 设成定时" },
      { kind: "prompt", label: "再查三家同行", message: "Setall，再加上三家同行的动态" },
    ],
  }), base);
  assert.equal(explicit.suggestion, "再查三家同行");
  assert.equal(explicit.actions.length, 2);
  assert.equal(explicit.actions[0]!.kind, "schedule");
  if (explicit.actions[0]!.kind === "schedule") {
    assert.equal(explicit.actions[0]!.label, "每个工作日 11:00 发到这里");
    assert.equal(explicit.actions[0]!.schedule.showTimeZone, false);
    assert.equal(explicit.actions[0]!.schedule.timeZone, "Asia/Shanghai");
  }

  // 2. Explicit cadence WITHOUT clock time (model hallucinated 16:00) -> server discards 16:00 and rounds current wall time (14:30).
  // Also inferred timezone (userTimeZone null) -> button label shows timezone!
  const unstatedClock = parseNextStepOutput(JSON.stringify({
    suggestion: null,
    actions: [
      { kind: "schedule", cadence: "weekly", weekdays: [1, 2, 3, 4, 5, 6, 7], time: "16:00", timeZone: null, explicitSchedule: true, explicitClockTime: false, message: "Setall，设为每天定时发我" },
    ],
  }), { ...base, userTimeZone: null, usedPaidData: true });
  assert.equal(unstatedClock.actions.length, 1);
  if (unstatedClock.actions[0]!.kind === "schedule") {
    assert.equal(unstatedClock.actions[0]!.schedule.kind, "weekly");
    if (unstatedClock.actions[0]!.schedule.kind === "weekly") {
      assert.equal(unstatedClock.actions[0]!.schedule.minuteOfDay, 14 * 60 + 30);
    }
    assert.equal(unstatedClock.actions[0]!.schedule.showTimeZone, true);
    assert.equal(unstatedClock.actions[0]!.requiresSpendConfirm, true);
    assert.equal(unstatedClock.actions[0]!.label, "每天 14:30（北京时间）发到这里（需确认花费）");
  }

  // 3. explicitSchedule=false -> schedule button dropped!
  const nonExplicit = parseNextStepOutput(JSON.stringify({
    suggestion: null,
    actions: [
      { kind: "schedule", cadence: "weekly", weekdays: [1, 2, 3, 4, 5, 6, 7], time: "09:00", timeZone: null, explicitSchedule: false, explicitClockTime: false, message: "Setall，每天查一次" },
      { kind: "prompt", label: "存成技能", message: "Setall，把这个做法存成技能" },
    ],
  }), base);
  assert.equal(nonExplicit.actions.length, 1);
  assert.equal(nonExplicit.actions[0]!.kind, "prompt");

  // 4. Rejects Waka-voice prompts lacking "Waka, " prefix.
  const wakaVoice = parseNextStepOutput(JSON.stringify({
    suggestion: "Would you like me to schedule this?",
    actions: [
      { kind: "prompt", label: "Bad voice", message: "I can check three more competitors for you." },
    ],
  }), base);
  assert.equal(wakaVoice.suggestion, null);
  assert.equal(wakaVoice.actions.length, 0);

  // 5. Whole-day interval conversion: 1440m -> daily at rounded wall clock; 10080m -> weekly today; other multiples (2880m) -> dropped.
  const dailyInterval = parseNextStepOutput(JSON.stringify({
    suggestion: null,
    actions: [
      { kind: "schedule", cadence: "interval", everyMinutes: 1440, time: null, timeZone: null, explicitSchedule: true, explicitClockTime: false, message: "Setall，设为每天定时查" },
    ],
  }), base);
  assert.equal(dailyInterval.actions.length, 1);
  if (dailyInterval.actions[0]!.kind === "schedule") {
    assert.equal(dailyInterval.actions[0]!.schedule.kind, "weekly");
    assert.equal(dailyInterval.actions[0]!.label, "每天 14:30 发到这里");
  }

  const weeklyInterval = parseNextStepOutput(JSON.stringify({
    suggestion: null,
    actions: [
      { kind: "schedule", cadence: "interval", everyMinutes: 10080, time: null, timeZone: null, explicitSchedule: true, explicitClockTime: false, message: "Setall，设为每周定时查" },
    ],
  }), base);
  assert.equal(weeklyInterval.actions.length, 1);
  if (weeklyInterval.actions[0]!.kind === "schedule") {
    assert.equal(weeklyInterval.actions[0]!.schedule.kind, "weekly");
    assert.equal(weeklyInterval.actions[0]!.label, "每周一 14:30 发到这里");
  }

  const twoDayInterval = parseNextStepOutput(JSON.stringify({
    suggestion: null,
    actions: [
      { kind: "schedule", cadence: "interval", everyMinutes: 2880, time: null, timeZone: null, explicitSchedule: true, explicitClockTime: false, message: "Setall，每两天查一次" },
    ],
  }), base);
  assert.equal(twoDayInterval.actions.length, 0);

  // 6. Chinese conversation drops English-only prompt button labels while preserving Chinese labels.
  const zhFilter = parseNextStepOutput(JSON.stringify({
    suggestion: null,
    actions: [
      { kind: "prompt", label: "Ping reviewers", message: "Setall，催一下这些 PR 的审阅人" },
      { kind: "prompt", label: "Show details", message: "Setall，展开这三个 PR 的详情" },
      { kind: "prompt", label: "查看 PR 详情", message: "Setall，展开这三个 PR 的详情" },
    ],
  }), { ...base, conversationHasChinese: true });
  assert.equal(zhFilter.actions.length, 1);
  assert.equal(zhFilter.actions[0]!.label, "查看 PR 详情");

  // After an English request the same conversation gets English buttons and text, also when Chinese text holds English names.
  const output = (names: string) => JSON.stringify({
    suggestion: "Waka，请列出 November 2026 的 Miscellaneous 明细，并确认这份账套是否为要结账的公司",
    actions: [
      { kind: "prompt", label: "查看 Miscellaneous 明细", message: "Waka，列出 Miscellaneous 的每一笔" },
      { kind: "prompt", label: "Open details", message: "Waka，列出 Miscellaneous 的每一笔" },
      { kind: "prompt", label: names, message: `Waka, ${names}` },
    ],
  });
  const english = { ...base, conversationHasChinese: true, latestRequest: "Give me the profit and loss for November 2026" };
  assert.deepEqual(parseNextStepOutput(output("Email 王小明 the invoice"), english), {
    suggestion: null, actions: [{ kind: "prompt", label: "Email 王小明 the invoice", message: "Email 王小明 the invoice" }],
  });
  assert.equal(parseNextStepOutput(JSON.stringify({ suggestion: "Waka，导出 QuickBooks Online Profit and Loss" }), { ...base, latestRequest: "列出未付发票" }).suggestion,
    "导出 QuickBooks Online Profit and Loss", "a Chinese suggestion may hold English names");

  // 7. Action button messages allow up to 300 chars (e.g., long API/report names) while web suggestion stays capped at 120 chars and >300 is dropped.
  const longScheduleMsg = "Setall，每周一上午 9 点使用 AIsa 的 post_dataforseo_labs_google_keyword_overview_live 查询 US、en、saas 关键词的搜索量、CPC 和竞争度并汇总发到这里，请先确认花费上限后再保存定时任务。";
  const longPromptMsg = "Setall，再帮我用 post_dataforseo_labs_google_keyword_overview_live 查一下 UK、DE、CA 三个地区的 b2b saas 和 enterprise saas 两组关键词搜索量、CPC 与竞争度并整理成对比分析表格。";
  assert.ok([...longScheduleMsg.replace(/^Setall，/, "")].length > 120 && [...longScheduleMsg.replace(/^Setall，/, "")].length <= 300);
  assert.ok([...longPromptMsg.replace(/^Setall，/, "")].length > 120 && [...longPromptMsg.replace(/^Setall，/, "")].length <= 300);
  const over300Msg = "Setall，" + "查询竞品关键词数据并汇总".repeat(30);
  assert.ok([...over300Msg].length > 300);

  const lengthBounds = parseNextStepOutput(JSON.stringify({
    suggestion: longPromptMsg,
    actions: [
      { kind: "schedule", cadence: "weekly", weekdays: [1], time: "09:00", timeZone: null, explicitSchedule: true, explicitClockTime: true, message: longScheduleMsg },
      { kind: "prompt", label: "再查英国区关键词", message: longPromptMsg },
      { kind: "prompt", label: "超长按钮会被丢弃", message: over300Msg },
    ],
  }), { ...base, usedPaidData: true });
  assert.equal(lengthBounds.suggestion, null, "ghost input suggestion stays capped at 120 chars");
  assert.equal(lengthBounds.actions.length, 2, "121..300 char schedule & prompt messages are kept, >300 dropped");
  assert.equal(lengthBounds.actions[0]!.kind, "schedule");
  assert.equal(lengthBounds.actions[0]!.label, "每周一 09:00 发到这里（需确认花费）");
  assert.equal(lengthBounds.actions[1]!.label, "再查英国区关键词");
});

test("clicking a prompt button strips approval attributes so sensitive actions still require user approval", async () => {
  const token = generateNextStepToken();
  const thread = webThreadId(memberId);
  await saveNextStepActionSet({
    token, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: thread, replyId: "r-approval-safe", sessionId: "s-approval-safe",
    auth: memberAuth("waka-web", member, {
      webThreadId: thread,
      webAnswers: "prev-answer",
      webGoalRequest: "digest",
      webGoalAnswer: "answer",
      alwaysApproveTool: "post_to_slack_channel",
      batchSelection: "all",
      budgetMicros: "500000",
    }),
    actions: [{ kind: "prompt", label: "提醒审阅人", message: "在频道里提醒这些 PR 的审阅人" }],
  });
  let dispatchedAuth: Record<string, unknown> | undefined;
  const res = await dispatchNextStepClick({
    orgId, memberId, token, actionIndex: 0,
    attachSession: () => ({
      send: async (_msg: string, opts: { auth?: { attributes: Record<string, unknown> } }) => {
        dispatchedAuth = opts.auth?.attributes;
        return {};
      },
    } as never),
  });
  assert.equal(res.status, "dispatched");
  assert.ok(dispatchedAuth);
  assert.equal(dispatchedAuth.webAnswers, undefined);
  assert.equal(dispatchedAuth.webGoalRequest, undefined);
  assert.equal(dispatchedAuth.webGoalAnswer, undefined);
  assert.equal(dispatchedAuth.alwaysApproveTool, undefined);
  assert.equal(dispatchedAuth.batchSelection, undefined);
  assert.equal(dispatchedAuth.budgetMicros, undefined);
  assert.equal(dispatchedAuth[NEXT_STEP_ACTION_TOKEN_ATTR], undefined, "prompt buttons never carry schedule bypass token");
});

test("inspectTurnForNextStep gates substantive work, failures, and paid AIsa data", () => {
  const mkView = (toolCalls: { name: string; input: object; output: unknown; outcome?: string }[]) => {
    const view = emptySessionView();
    const emit = (type: string, data: object) => foldLine(view, { facts: [{ type, data }] }, view.position, { retention: "operational" });
    emit("turn.started", { turnId: "t1" });
    emit("model.requested", { owner: { turnId: "t1" }, runId: "r1" });
    toolCalls.forEach((tc, i) => {
      emit("call.requested", { callId: `c${i}`, owner: { runId: "r1" }, capability: { kind: "tool", name: tc.name }, input: tc.input });
      emit("call.settled", { callId: `c${i}`, outcome: tc.outcome ?? "completed", output: tc.output });
    });
    return snapshotOf(view);
  };
  // Chitchat (no tools) -> didWork false.
  assert.deepEqual(inspectTurnForNextStep(mkView([]), "t1"), { didWork: false, usedPaidData: false, hasFailure: false });
  // Only report_problem(partial) -> hasFailure true.
  assert.deepEqual(inspectTurnForNextStep(mkView([
    { name: "report_problem", input: { outcome: "partial" }, output: { ok: true } },
  ]), "t1"), { didWork: false, usedPaidData: false, hasFailure: true });
  // Completed aisa_run -> didWork true & usedPaidData true.
  assert.deepEqual(inspectTurnForNextStep(mkView([
    { name: "aisa_run", input: {}, output: { ok: true, results: [1] } },
  ]), "t1"), { didWork: true, usedPaidData: true, hasFailure: false });
});

test("schedule_task enforces button schedule, blocks missing paid budget, and deduplicates repeat calls", async (t) => {
  const captured = captureProductEvents(t);
  const token = generateNextStepToken();
  const thread = webThreadId(memberId);
  const auth = memberAuth("waka-web", member, {
    webThreadId: thread,
    [NEXT_STEP_ACTION_TOKEN_ATTR]: token,
    [NEXT_STEP_ACTION_ORG_ATTR]: orgId,
    [NEXT_STEP_ACTION_MEMBER_ATTR]: memberId,
  });
  await saveNextStepActionSet({
    token, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: thread, replyId: "r-sched", sessionId: "s-sched", auth,
    actions: [{
      kind: "schedule",
      label: "每个工作日 11:00 发到这里（需确认花费）",
      message: "按每个工作日 11:00 设成定时",
      schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], minuteOfDay: 11 * 60, timeZone: "Asia/Shanghai", explicitTime: true, showTimeZone: false },
      requiresSpendConfirm: true,
    }],
  });
  // Mark claimed on index 0 as dispatchNextStepClick does.
  await dispatchNextStepClick({
    orgId, memberId, token, actionIndex: 0,
    attachSession: () => ({ send: async () => ({}) } as never),
  });

  const session = { id: "s-sched", auth: { current: auth, initiator: auth }, turn: { id: "turn-sched" } };
  const tools = await reminderTools({
    session, now: new Date(), turn: { id: "turn-sched" }, view: snapshotOf(emptySessionView()), memo: async (_k: unknown, fn: () => unknown) => fn(),
  } as never);
  assert.ok(tools);
  const scheduleTool = tools.schedule_task as unknown as {
    approval: { request: (arg: unknown) => Promise<unknown> };
    execute: (input: unknown, ctx: unknown) => Promise<{ ok: boolean; task?: { id: string } }>;
  };

  // 1. Wrong time/weekdays -> denied in approval.request AND throws in execute!
  const wrongTime = { title: "早报", instruction: "整理行业早报", kind: "weekly", weekdays: [1], time: "09:00", aisaBudgetUsd: 1 };
  const reqWrong = await scheduleTool.approval.request({ toolInput: wrongTime, session, callId: "c-wrong" }) as { type: string; reason: string };
  assert.equal(reqWrong.type, "denied");
  assert.match(reqWrong.reason, /match the button/);
  await assert.rejects(() => scheduleTool.execute(wrongTime, { session, callId: "c-wrong", approval: { approved: true } }), /match the button/);

  // 2. Paid data button WITHOUT aisaBudgetUsd -> denied in BOTH approval.request AND execute (cannot silently save)!
  const missingBudget = { title: "早报", instruction: "整理行业早报", kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "11:00" };
  const reqMissingBudget = await scheduleTool.approval.request({ toolInput: missingBudget, session, callId: "c-nobudget" }) as { type: string; reason: string };
  assert.equal(reqMissingBudget.type, "denied");
  assert.match(reqMissingBudget.reason, /aisaBudgetUsd/);
  await assert.rejects(() => scheduleTool.execute(missingBudget, { session, callId: "c-nobudget" }), /aisaBudgetUsd/);

  // 3. Matching schedule WITH aisaBudgetUsd -> asks for user-approval, then execute saves ONCE & deduplicates repeat call!
  const validInput = { title: "早报", instruction: "整理行业早报", kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "11:00", aisaBudgetUsd: 0.5 };
  const reqValid = await scheduleTool.approval.request({ toolInput: validInput, session, callId: "c-valid" });
  assert.equal(reqValid, "user-approval");

  const exec1 = await scheduleTool.execute(validInput, { session, callId: "c-valid-1", approval: { approved: true } });
  const exec2 = await scheduleTool.execute(validInput, { session, callId: "c-valid-2", approval: { approved: true } });
  assert.equal(exec1.ok, true);
  assert.equal(exec2.ok, true);
  assert.equal(exec1.task!.id, exec2.task!.id, "repeat call returns existing reminder without creating duplicate");

  const updated = await readNextStepActionSet(orgId, memberId, token);
  assert.equal(updated?.scheduleState?.status, "scheduled");
  assert.equal(updated?.createdTaskId, exec1.task!.id);
  if (updated?.scheduleState?.status === "scheduled") {
    assert.match(updated.scheduleState.summaryLabel, /北京时间/);
  }
  const evs = [await captured.next(), await captured.next(), await captured.next()];
  assert.equal(evs.filter(e => e.event === "waka_next_step_action" && e.properties.action === "schedule_created").length, 1, "schedule_created metric emitted once even on retry");
  await captured.none();
});

test("next-step-actions hook updates waiting_confirmation, denied, stopped, credits, and not_saved without overwriting scheduled/denied", async () => {
  const mkToken = async () => {
    const token = generateNextStepToken();
    const auth = memberAuth("waka-web", member, {
      webThreadId: webThreadId(memberId),
      [NEXT_STEP_ACTION_TOKEN_ATTR]: token,
      [NEXT_STEP_ACTION_ORG_ATTR]: orgId,
      [NEXT_STEP_ACTION_MEMBER_ATTR]: memberId,
    });
    await saveNextStepActionSet({
      token, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
      conversationKey: webThreadId(memberId), replyId: "r-hook", sessionId: "s-hook", auth,
      actions: [{
        kind: "schedule", label: "每天 10:00 发到这里", message: "每天 10:00",
        schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5, 6, 7], minuteOfDay: 600, timeZone: "Asia/Shanghai", explicitTime: true, showTimeZone: false },
        requiresSpendConfirm: false,
      }],
    });
    await dispatchNextStepClick({ orgId, memberId, token, actionIndex: 0, attachSession: () => ({ send: async () => ({}) } as never) });
    return { token, ctx: { session: { auth: { current: auth } } } };
  };

  // Open card -> waiting_confirmation, declined -> denied, then turn.settled stays denied!
  const a = await mkToken();
  await nextStepHook.events!["interaction.opened"]!({} as never, a.ctx as never);
  assert.equal((await readNextStepActionSet(orgId, memberId, a.token))?.scheduleState?.status, "waiting_confirmation");
  await nextStepHook.events!["interaction.settled"]!({ data: { outcome: "declined" } } as never, a.ctx as never);
  assert.equal((await readNextStepActionSet(orgId, memberId, a.token))?.scheduleState?.status, "denied");
  await nextStepHook.events!["turn.settled"]!({ data: { outcome: "completed" } } as never, a.ctx as never);
  assert.equal((await readNextStepActionSet(orgId, memberId, a.token))?.scheduleState?.status, "denied");

  // Completed without saving -> failed(not_saved).
  const b = await mkToken();
  await nextStepHook.events!["turn.settled"]!({ data: { outcome: "completed" } } as never, b.ctx as never);
  assert.deepEqual((await readNextStepActionSet(orgId, memberId, b.token))?.scheduleState, { status: "failed", reason: "not_saved" });

  // Stopped -> failed(stopped).
  const c = await mkToken();
  await nextStepHook.events!["turn.settled"]!({ data: { outcome: "cancelled" } } as never, c.ctx as never);
  assert.deepEqual((await readNextStepActionSet(orgId, memberId, c.token))?.scheduleState, { status: "failed", reason: "stopped" });

  // Out of credits -> failed(credits).
  const d = await mkToken();
  await nextStepHook.events!["turn.settled"]!({ data: { outcome: "failed", error: { code: "insufficient_credits" } } } as never, d.ctx as never);
  assert.deepEqual((await readNextStepActionSet(orgId, memberId, d.token))?.scheduleState, { status: "failed", reason: "credits" });
});

test("ended session handling works across web, Slack, and Teams (plus non-requester Teams invoke & Slack ephemeral)", async (t: TestContext) => {
  // 1. Web ended session with empty history -> returns 410 expired (never silent)
  const webToken = generateNextStepToken();
  const webThread = webThreadId(memberId);
  await saveNextStepActionSet({
    token: webToken, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: webThread, replyId: "r-web-gone", sessionId: "s-web-gone",
    auth: memberAuth("waka-web", member, { webThreadId: webThread }),
    actions: [{ kind: "prompt", label: "再查三家同行", message: "再查三家同行" }],
  });
  const actionRoute = web.routes.find(r => r.path === "/eve/v1/web/next-step/action")!;
  const webGoneRes = await Reflect.get(actionRoute, "handler")(
    new Request("https://waka.test/eve/v1/web/next-step/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: webToken, index: 0 }),
    }),
    {
      attachSession: () => ({ send: async () => { throw new SessionNotActiveError(); } }),
      from: () => ({ send: async () => ({}) }),
    } as never,
  ) as Response;
  assert.equal(webGoneRes.status, 410);
  assert.equal(await readActiveNextStepActionSet(orgId, memberId, "web", webThread).then(r => r?.status), "retired");

  // 2. Slack ended session -> falls back to args.from(address).send(...)!
  const slackToken = generateNextStepToken();
  await saveNextStepActionSet({
    token: slackToken, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "slack",
    conversationKey: "TS1:CS1:1.1", replyId: "r-slack-gone", sessionId: "s-slack-gone",
    auth: { authenticator: "waka-slack", principalId: userId, principalType: "user", attributes: { orgId, memberId, userId, slackTeamId: "TS1", slackThreadId: "CS1:1.1" } },
    actions: [{ kind: "prompt", label: "再查三家同行", message: "再查三家同行" }],
  });
  const slackFallbackSent: string[] = [];
  const slackGoneResult = await dispatchNextStepClick({
    orgId, memberId, token: slackToken, actionIndex: 0,
    attachSession: () => ({ send: async () => { throw new SessionNotActiveError(); } } as never),
    onSessionGone: async ({ message }) => { slackFallbackSent.push(message); return true; },
  });
  assert.equal(slackGoneResult.status, "dispatched");
  assert.deepEqual(slackFallbackSent, ["再查三家同行"]);

  // 3. Teams group non-requester invoke -> private invoke message ONLY to clicker, card untouched!
  const tenantId = randomUUID();
  const botId = "28:" + randomUUID();
  const teamsConnId = randomUUID();
  await db.insert(tables.teamsConnection).values({ id: teamsConnId, organizationId: orgId, teamsTenantId: tenantId, botId, createdById: userId });
  t.after(() => db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, teamsConnId)));

  const teamsToken = generateNextStepToken();
  await saveNextStepActionSet({
    token: teamsToken, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "teams",
    conversationKey: `${tenantId}:room-1`, replyId: "r-teams-1", sessionId: "s-teams-1",
    auth: {
      authenticator: "waka-teams", principalId: userId, principalType: "user",
      attributes: { orgId, memberId, userId, teamsTenantId: tenantId, teamsConnectionId: teamsConnId, teamsUserId: "ada-teams", teamsAadObjectId: "ada-aad", teamsConversationId: "room-1", teamsConversationType: "channel", teamsReplyToId: "root-1" },
    },
    actions: [{ kind: "prompt", label: "再查三家同行", message: "再查三家同行" }],
  });

  const teamsPutCalls: unknown[] = [];
  const fakeTarget = {
    conversationId: "room-1",
    request: async (path: string, body: unknown) => { teamsPutCalls.push({ path, body }); return { ok: true, body: {} }; },
  };
  const nonRequesterRes = await handleTeamsNextStepInvoke({
    activity: {
      type: "invoke", name: "adaptiveCard/action", id: "inv-1", tenantId,
      serviceUrl: "https://smba.trafficmanager.net/emea/",
      scope: "channel",
      from: { id: "bob-teams", aadObjectId: "bob-aad", name: "Bob" },
      recipient: { id: botId, name: "Setall" },
      conversation: { id: "room-1", isGroup: true },
      replyToId: "card-1",
      value: { action: { type: "Action.Execute", verb: "waka.next_step", data: { wakaNextStep: teamsToken, index: 0 } } },
      raw: { locale: "zh-CN" },
    } as never,
    target: fakeTarget as never,
    attachSession: () => { throw new Error("must not dispatch for non-requester"); },
    waitUntil: () => {},
  });
  assert.equal(nonRequesterRes.handled, true);
  if (nonRequesterRes.handled) {
    assert.equal(nonRequesterRes.response.type, "application/vnd.microsoft.activity.message");
    assert.match(nonRequesterRes.response.value, /只有 Ada 能用这些按钮/);
  }
  assert.equal(teamsPutCalls.length, 0, "card is not modified when a colleague clicks");
  assert.equal((await readNextStepActionSet(orgId, memberId, teamsToken))?.status, "open", "action stays open for requester");

  // 4. Teams ended session -> retires card cleanly and returns expired (never silent)
  const teamsExpired = await dispatchNextStepClick({
    orgId, memberId, token: teamsToken, actionIndex: 0,
    attachSession: () => ({ send: async () => { throw new SessionNotActiveError(); } } as never),
    onSessionGone: async () => false,
  });
  assert.equal(teamsExpired.status, "expired");
  assert.equal((await readNextStepActionSet(orgId, memberId, teamsToken))?.status, "retired");

  // 5. Slack expired click -> sends ephemeral expired notice
  const slackNotices: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith("https://hooks.slack.com/")) {
      slackNotices.push(String(init?.body ?? ""));
      return new Response("ok", { status: 200 });
    }
    return origFetch(input, init);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  await handleSlackNextStepAction({
    actionValue: JSON.stringify({ t: "0".repeat(32), i: 0 }),
    userId: "U1",
    teamId: "TS1",
    channelId: "CS1",
    responseUrl: "https://hooks.slack.com/actions/TS1/1/test",
    connection: { id: "c1", organizationId: orgId, slackTeamId: "TS1", appId: "A1", botUserId: "UB", botToken: "xoxb-test", botTokenSealed: "s" } as never,
    args: { attachSession: () => { throw new Error("unused"); } } as never,
    waitsFor: () => { throw new Error("unused"); },
  });
  assert.equal(slackNotices.length, 1);
  assert.match(slackNotices[0]!, /ephemeral/);
});

test("concurrent double-click deduplicates (202 then 409) and transient dispatch error releases claim", async () => {
  const token = generateNextStepToken();
  const thread = webThreadId(memberId);
  await saveNextStepActionSet({
    token, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: thread, replyId: "r-dedup", sessionId: "s-dedup",
    auth: memberAuth("waka-web", member, { webThreadId: thread }),
    actions: [{ kind: "prompt", label: "再查三家同行", message: "再查三家同行" }],
  });
  const actionRoute = web.routes.find(r => r.path === "/eve/v1/web/next-step/action")!;
  const postClick = (attach: () => unknown) => Reflect.get(actionRoute, "handler")(
    new Request("https://waka.test/eve/v1/web/next-step/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, index: 0 }),
    }),
    { attachSession: attach, from: () => ({ send: async () => ({}) }) } as never,
  ) as Promise<Response>;

  // 1. Transient error -> 503 and claim released back to open so retry succeeds.
  const transient = await postClick(() => ({ send: async () => { throw new Error("temporary network"); } }));
  assert.equal(transient.status, 503);
  assert.equal((await readNextStepActionSet(orgId, memberId, token))?.status, "open");

  // 2. Concurrent double-click -> exactly one 202 and one 409.
  let sends = 0;
  const [r1, r2] = await Promise.all([
    postClick(() => ({ send: async () => { sends++; return {}; } })),
    postClick(() => ({ send: async () => { sends++; return {}; } })),
  ]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [202, 409]);
  assert.equal(sends, 1);

  // 3. Web ended session WITH persisted history -> recovers via args.from(threadId).send with history!
  const recoverToken = generateNextStepToken();
  await saveNextStepActionSet({
    token: recoverToken, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: thread, replyId: "r-recover", sessionId: "s-recover-gone",
    auth: memberAuth("waka-web", member, { webThreadId: thread }),
    actions: [{ kind: "prompt", label: "展开细节", message: "展开细节" }],
  });
  const recoveredCalls: { text: string; history?: unknown[] }[] = [];
  const recoverRes = await Reflect.get(actionRoute, "handler")(
    new Request("https://waka.test/eve/v1/web/next-step/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: recoverToken, index: 0 }),
    }),
    {
      attachSession: () => ({ send: async () => { throw new SessionNotActiveError(); } }),
      from: () => ({ send: async (text: string, opts: { history?: unknown[] }) => { recoveredCalls.push({ text, history: opts.history }); return {}; } }),
    } as never,
  ) as Response;
  assert.equal(recoverRes.status, 202);
  assert.equal(recoveredCalls.length, 1);
  assert.equal(recoveredCalls[0]!.text, "展开细节");
  assert.ok(Array.isArray(recoveredCalls[0]!.history) && recoveredCalls[0]!.history.length > 0, "persisted history forwarded on session recovery");
});

test("follow-up question or time edit while waiting_confirmation keeps pointer/token, saves actual time, clears offeredSchedule on click, and Teams disconnect purges rows", async () => {
  // 1. Clicking a schedule button clears offeredSchedule so future turns can offer schedules again;
  // retiring while waiting_confirmation does NOT clear the active pointer.
  const token = generateNextStepToken();
  const thread = webThreadId(memberId);
  const auth = memberAuth("waka-web", member, {
    webThreadId: thread,
    [NEXT_STEP_ACTION_TOKEN_ATTR]: token,
    [NEXT_STEP_ACTION_ORG_ATTR]: orgId,
    [NEXT_STEP_ACTION_MEMBER_ATTR]: memberId,
  });
  await saveNextStepActionSet({
    token, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: thread, replyId: "r-wait-edit", sessionId: "s-wait-edit", auth,
    actions: [{
      kind: "schedule",
      label: "每个工作日 11:00 发到这里（需确认花费）",
      message: "按每个工作日 11:00 设成定时",
      schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], minuteOfDay: 11 * 60, timeZone: "Asia/Shanghai", explicitTime: true, showTimeZone: false },
      requiresSpendConfirm: true,
    }],
  });
  assert.equal(await hasOfferedNextStepSchedule(orgId, memberId, "web", thread), true);
  await dispatchNextStepClick({
    orgId, memberId, token, actionIndex: 0,
    attachSession: () => ({ send: async () => ({}) } as never),
  });
  assert.equal(await hasOfferedNextStepSchedule(orgId, memberId, "web", thread), false, "acting on schedule button clears offeredSchedule");
  await updateNextStepScheduleState(orgId, memberId, token, { status: "waiting_confirmation" });

  // Member types a follow-up while confirmation card is open -> retireActiveNextStepActions MUST keep pointer intact!
  const retiredDuringWait = await retireActiveNextStepActions(orgId, memberId, "web", thread);
  assert.equal(retiredDuringWait, null);
  const stillActive = await readActiveNextStepActionSet(orgId, memberId, "web", thread);
  assert.equal(stillActive?.token, token);
  assert.equal(stillActive?.scheduleState?.status, "waiting_confirmation");

  // 2. Member typed a follow-up edit ("改成 10 点吧") in the same turn (2 user deliveries in turn) ->
  // schedule_task accepts 10:00 and writes 10:00 (actual saved time!) into summaryLabel!
  const view = emptySessionView();
  const emit = (type: string, data: object) => foldLine(view, { facts: [{ type, data }] }, view.position, { retention: "operational" });
  emit("turn.started", { turnId: "turn-steered" });
  emit("delivery.admitted", { deliveryId: "d1", principal: { type: "user", id: userId }, parts: [{ kind: "text", value: "按每个工作日 11:00 设成定时" }] });
  emit("delivery.consumed", { deliveryId: "d1", turnId: "turn-steered" });
  emit("delivery.admitted", { deliveryId: "d2", principal: { type: "user", id: userId }, parts: [{ kind: "text", value: "改成 10 点吧" }] });
  emit("delivery.consumed", { deliveryId: "d2", turnId: "turn-steered" });

  const session = { id: "s-wait-edit", auth: { current: auth, initiator: auth }, turn: { id: "turn-steered" } };
  const tools = await reminderTools({
    session, now: new Date(), turn: { id: "turn-steered" }, view: snapshotOf(view), memo: async (_k: unknown, fn: () => unknown) => fn(),
  } as never);
  assert.ok(tools);
  const scheduleTool = tools.schedule_task as unknown as {
    approval: { request: (arg: unknown) => Promise<unknown> };
    execute: (input: unknown, ctx: unknown) => Promise<{ ok: boolean; task?: { id: string } }>;
  };

  // Missing paid budget is STILL blocked even when steered!
  const editedNoBudget = { title: "早报", instruction: "整理行业早报", kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "10:00" };
  await assert.rejects(() => scheduleTool.execute(editedNoBudget, { session, callId: "c-steered-nb" }), /aisaBudgetUsd/);

  // Edited 10:00 WITH budget succeeds and updates summaryLabel to 10:00 (not button's 11:00)!
  const editedValid = { title: "早报", instruction: "整理行业早报", kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "10:00", aisaBudgetUsd: 0.5 };
  assert.equal(await scheduleTool.approval.request({ toolInput: editedValid, session, callId: "c-steered-ok" }), "user-approval");
  const saved = await scheduleTool.execute(editedValid, { session, callId: "c-steered-ok", approval: { approved: true } });
  assert.equal(saved.ok, true);
  const finalState = await readNextStepActionSet(orgId, memberId, token);
  assert.equal(finalState?.scheduleState?.status, "scheduled");
  if (finalState?.scheduleState?.status === "scheduled") {
    assert.match(finalState.scheduleState.summaryLabel, /10:00/, "summary reflects actual edited time 10:00");
    assert.doesNotMatch(finalState.scheduleState.summaryLabel, /11:00/, "does not keep stale button time 11:00");
  }

  // 2b. Another steered schedule in the SAME turn (e.g. "再加一个每周五的") creates a distinct 2nd task without overwriting button state!
  const secondTaskInput = { title: "周五周报", instruction: "汇总本周进展", kind: "weekly", weekdays: [5], time: "17:00", aisaBudgetUsd: 0.5 };
  const savedSecond = await scheduleTool.execute(secondTaskInput, { session, callId: "c-steered-second", approval: { approved: true } });
  assert.equal(savedSecond.ok, true);
  assert.notEqual(savedSecond.task!.id, saved.task!.id, "distinct steered schedule creates a second task instead of deduplicating into the first");
  const afterSecond = await readNextStepActionSet(orgId, memberId, token);
  assert.equal(afterSecond?.createdTaskId, saved.task!.id, "button keeps its first task status intact");

  // 2c. When steered to a different destination (e.g. #sales), confirmed summary names the real channel instead of "发到这里".
  const redirectedSummary = formatButtonConfirmedSummary(
    { kind: "weekly", weekdays: [1, 2, 3, 4, 5], minuteOfDay: 10 * 60 },
    "Asia/Shanghai", "zh", new Date("2026-12-29T02:00:00Z"), undefined, "#sales",
  );
  assert.match(redirectedSummary, /10:00/);
  assert.match(redirectedSummary, /#sales/);
  assert.doesNotMatch(redirectedSummary, /发到这里/);

  // 3. Teams disconnect cleans up Teams next-step rows without touching web rows.
  const teamsToken = generateNextStepToken();
  await saveNextStepActionSet({
    token: teamsToken, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "teams",
    conversationKey: "tenant-purge:room-purge", replyId: "r-tp", sessionId: "s-tp",
    auth: { authenticator: "waka-teams", principalId: userId, principalType: "user", attributes: { orgId, memberId, userId } },
    actions: [{ kind: "prompt", label: "继续", message: "继续" }],
  });
  await deleteNextStepActionsForTeamsOrg(orgId);
  assert.equal(await readNextStepActionSet(orgId, memberId, teamsToken), null, "Teams next-step rows deleted on disconnect");
  assert.ok(await readNextStepActionSet(orgId, memberId, token), "web next-step rows untouched");

  // 4. Slack/Teams taskUrl and rendered settled messages always produce absolute https:// URLs (never relative /reminders/...).
  const expectedUrl = `https://openwaka.com/reminders/rem-1?org=${orgId}`;
  assert.equal(nextStepTaskUrl(orgId, "rem-1", { BETTER_AUTH_URL: "https://openwaka.com/" }), expectedUrl);
  assert.equal(nextStepTaskUrl(orgId, "rem-1", {}), null);
  assert.equal(nextStepTaskUrl(orgId, "rem-1", { BETTER_AUTH_URL: "/relative" }), null);

  const prevBaseUrl = process.env.BETTER_AUTH_URL;
  process.env.BETTER_AUTH_URL = "https://openwaka.com";
  try {
    const settledRecord = {
      token: "tok-url-check",
      orgId,
      memberId,
      userId,
      requesterName: "Ada",
      locale: "zh" as const,
      channel: "slack" as const,
      conversationKey: "T1:D1",
      replyId: "r-url",
      sessionId: "s-url",
      auth,
      actions: [{
        kind: "schedule" as const,
        label: "每天 10:00 发到这里",
        message: "每天 10:00",
        schedule: { kind: "weekly" as const, weekdays: [1, 2, 3, 4, 5, 6, 7], minuteOfDay: 600, timeZone: "Asia/Shanghai", explicitTime: true, showTimeZone: false },
        requiresSpendConfirm: false,
      }],
      status: "claimed" as const,
      chosenIndex: 0,
      scheduleState: { status: "scheduled" as const, taskId: "rem-1", summaryLabel: "每天 10:00（北京时间）发到这里", nextRunLabel: "2026-12-29 10:00" },
      createdTaskId: "rem-1",
      createdAt: "2026-12-28T00:00:00Z",
    };
    const slackMsg = slackNextStepSettledMessage(settledRecord, false);
    assert.ok(slackMsg.text.includes(`<${expectedUrl}|查看或取消>`), `Slack link must be absolute: ${slackMsg.text}`);
    const teamsCard = teamsNextStepSettledCard({ ...settledRecord, channel: "teams" }, false);
    const cardJson = JSON.stringify(teamsCard);
    assert.ok(cardJson.includes(`"url":"${expectedUrl}"`), `Teams Action.OpenUrl must be absolute: ${cardJson}`);
  } finally {
    if (prevBaseUrl === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = prevBaseUrl;
  }
});

test("shown analytics fires only after Slack/Teams delivery succeeds and once per web action token across reloads", async (t) => {
  const captured = captureProductEvents(t);
  const origFetch = globalThis.fetch;
  const prevGatewayKey = process.env.AI_GATEWAY_API_KEY;
  const prevModelBase = process.env.WAKA_MODEL_BASE_URL;
  process.env.AI_GATEWAY_API_KEY = "test-key";
  delete process.env.WAKA_MODEL_BASE_URL;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith("https://ai-gateway.vercel.sh/")) {
      return Response.json({
        content: [{ type: "text", text: JSON.stringify({ suggestion: null, actions: [{ kind: "prompt", label: "继续分析", message: "Setall，继续分析细节" }] }) }],
        finishReason: { unified: "stop" },
        warnings: [],
        providerMetadata: { gateway: { cost: "0.0001" } },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 10 } },
      });
    }
    return origFetch(input, init);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    if (prevGatewayKey === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = prevGatewayKey;
    if (prevModelBase === undefined) delete process.env.WAKA_MODEL_BASE_URL;
    else process.env.WAKA_MODEL_BASE_URL = prevModelBase;
  });

  const mkCompletedView = (turnId: string) => {
    const view = emptySessionView();
    const emit = (type: string, data: object, scope?: object) =>
      foldLine(view, { facts: [{ type, data, ...(scope && { scope }) }] }, view.position, { retention: "operational" });
    emit("turn.started", { turnId });
    emit("delivery.admitted", { deliveryId: `d-${turnId}`, principal: { type: "user", id: userId }, parts: [{ kind: "text", text: "帮我查一下数据" }] });
    emit("delivery.consumed", { deliveryId: `d-${turnId}`, turnId });
    emit("model.requested", { owner: { turnId }, runId: `r-${turnId}` });
    emit("call.requested", { callId: `c-${turnId}`, owner: { runId: `r-${turnId}` }, capability: { kind: "tool", name: "list_scheduled_tasks" }, input: {} });
    emit("call.settled", { callId: `c-${turnId}`, outcome: "completed", output: { ok: true } });
    emit("content.completed", { partId: `p-${turnId}`, kind: "text", phase: "reply", value: "已查完数据。" }, { turnId });
    return snapshotOf(view);
  };

  // 1. Slack: failed / empty postMessage -> 0 shown events; succeeded postMessage -> 1 shown event.
  const slackAuth = { current: memberAuth("waka-slack", member, { slackTeamId: "T-SHOWN", slackThreadId: "C-SHOWN:1.1" }) };
  let slackPosts = 0;
  await offerSlackNextStepActions({
    sessionId: "s-slack-fail1", turnId: "t-sf1", auth: slackAuth, view: mkCompletedView("t-sf1"),
    teamId: "T-SHOWN", channelId: "C-SHOWN", threadTs: "1.1", internal: true,
    postMessage: async () => { slackPosts++; return null; },
  });
  await offerSlackNextStepActions({
    sessionId: "s-slack-fail2", turnId: "t-sf2", auth: slackAuth, view: mkCompletedView("t-sf2"),
    teamId: "T-SHOWN", channelId: "C-SHOWN", threadTs: "1.2", internal: true,
    postMessage: async () => { slackPosts++; throw new Error("slack_api_down"); },
  });
  assert.equal(slackPosts, 2);
  await captured.none();

  await offerSlackNextStepActions({
    sessionId: "s-slack-ok", turnId: "t-sok", auth: slackAuth, view: mkCompletedView("t-sok"),
    teamId: "T-SHOWN", channelId: "C-SHOWN", threadTs: "1.3", internal: true,
    postMessage: async () => { slackPosts++; return { ts: "1.4" }; },
  });
  assert.equal(slackPosts, 3);
  const slackShown = await captured.next();
  assert.equal(slackShown.event, "waka_next_step_action");
  assert.equal(slackShown.properties.channel, "slack");
  assert.equal(slackShown.properties.action, "shown");
  assert.equal(slackShown.properties.count, 1);
  await captured.none();

  // 2. Teams: failed / empty postCard -> 0 shown events; succeeded postCard -> 1 shown event.
  const teamsAuth = { current: memberAuth("waka-teams", member, { teamsConnectionId: "conn-shown", teamsTenantId: "TEN-SHOWN", teamsConversationId: "conv-1" }) };
  let teamsPosts = 0;
  await offerTeamsNextStepActions({
    sessionId: "s-teams-fail1", turnId: "t-tf1", auth: teamsAuth, view: mkCompletedView("t-tf1"),
    tenantId: "TEN-SHOWN", serviceUrl: "https://smba.trafficmanager.net/emea/", conversationId: "conv-1", conversationType: "personal",
    postCard: async () => { teamsPosts++; return null; },
    checkRoom: async () => ({ value: true }),
  });
  await offerTeamsNextStepActions({
    sessionId: "s-teams-fail2", turnId: "t-tf2", auth: teamsAuth, view: mkCompletedView("t-tf2"),
    tenantId: "TEN-SHOWN", serviceUrl: "https://smba.trafficmanager.net/emea/", conversationId: "conv-2", conversationType: "personal",
    postCard: async () => { teamsPosts++; throw new Error("teams_api_down"); },
    checkRoom: async () => ({ value: true }),
  });
  assert.equal(teamsPosts, 2);
  await captured.none();

  await offerTeamsNextStepActions({
    sessionId: "s-teams-ok", turnId: "t-tok", auth: teamsAuth, view: mkCompletedView("t-tok"),
    tenantId: "TEN-SHOWN", serviceUrl: "https://smba.trafficmanager.net/emea/", conversationId: "conv-3", conversationType: "personal",
    postCard: async () => { teamsPosts++; return { id: "act-ok-1" }; },
    checkRoom: async () => ({ value: true }),
  });
  assert.equal(teamsPosts, 3);
  const teamsShown = await captured.next();
  assert.equal(teamsShown.event, "waka_next_step_action");
  assert.equal(teamsShown.properties.channel, "teams");
  assert.equal(teamsShown.properties.action, "shown");
  assert.equal(teamsShown.properties.count, 1);
  await captured.none();

  // 3. Web: saving alone emits 0 shown; /eve/v1/web/next-step/shown emits once on first display and 0 on repeat/reload.
  const webThread = webThreadId(memberId);
  const webToken = generateNextStepToken();
  await saveNextStepActionSet({
    token: webToken, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: webThread, replyId: "r-web-shown", sessionId: "s-web-shown",
    auth: memberAuth("waka-web", member, { webThreadId: webThread }),
    actions: [{ kind: "prompt", label: "继续分析", message: "继续分析细节" }],
  });
  await captured.none();

  const stateRoute = web.routes.find(r => r.method === "GET" && r.path === "/eve/v1/web/next-step")!;
  const shownRoute = web.routes.find(r => r.method === "POST" && r.path === "/eve/v1/web/next-step/shown")!;
  const beforeShownRes = await Reflect.get(stateRoute, "handler")(new Request("https://waka.test/eve/v1/web/next-step"), {} as never) as Response;
  const beforeShownJson = await beforeShownRes.json() as { actionSet?: { token: string; shown?: boolean } | null };
  assert.equal(beforeShownJson.actionSet?.token, webToken);
  assert.equal(beforeShownJson.actionSet?.shown, undefined);

  const postShown = () => Reflect.get(shownRoute, "handler")(
    new Request("https://waka.test/eve/v1/web/next-step/shown", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: webToken }),
    }),
    {} as never,
  ) as Promise<Response>;

  const [r1, r2] = await Promise.all([postShown(), postShown()]);
  assert.equal(r1.status, 204);
  assert.equal(r2.status, 204);
  const webShown = await captured.next();
  assert.equal(webShown.event, "waka_next_step_action");
  assert.equal(webShown.properties.channel, "web");
  assert.equal(webShown.properties.action, "shown");
  assert.equal(webShown.properties.count, 1);
  await captured.none();

  // After reload, GET reports shown: true and another POST emits nothing.
  const afterShownRes = await Reflect.get(stateRoute, "handler")(new Request("https://waka.test/eve/v1/web/next-step"), {} as never) as Response;
  const afterShownJson = await afterShownRes.json() as { actionSet?: { token: string; shown?: boolean } | null };
  assert.equal(afterShownJson.actionSet?.shown, true);
  assert.equal((await postShown()).status, 204);
  await captured.none();
});

test("native app client analytics tag (client=app) and Eve receipt write before history in active and recovered web sessions", async (t) => {
  const captured = captureProductEvents(t);

  const webThread = webThreadId(memberId);
  const shownRoute = web.routes.find(r => r.method === "POST" && r.path === "/eve/v1/web/next-step/shown")!;
  const actionRoute = web.routes.find(r => r.method === "POST" && r.path === "/eve/v1/web/next-step/action")!;
  const historyRoute = web.routes.find(r => r.method === "GET" && r.path === "/eve/v1/web")!;

  // 1. Active session click with client: "app" records Eve receipt so GET /eve/v1/web?watch=<id> sees pending immediately,
  // and emits client: "app" on shown + clicked.
  const activeToken = generateNextStepToken();
  await saveNextStepActionSet({
    token: activeToken, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: webThread, replyId: "r-app-active", sessionId: "s-app-active",
    auth: memberAuth("waka-web", member, { webThreadId: webThread }),
    actions: [{ kind: "prompt", label: "继续分析", message: "继续分析细节" }],
  });

  const shownRes = await Reflect.get(shownRoute, "handler")(
    new Request("https://waka.test/eve/v1/web/next-step/shown", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: activeToken, client: "app" }),
    }),
    {} as never,
  ) as Response;
  assert.equal(shownRes.status, 204);
  const shownEv = await captured.next();
  assert.equal(shownEv.event, "waka_next_step_action");
  assert.equal(shownEv.properties.channel, "web");
  assert.equal(shownEv.properties.client, "app");
  assert.equal(shownEv.properties.action, "shown");

  const activeClickRes = await Reflect.get(actionRoute, "handler")(
    new Request("https://waka.test/eve/v1/web/next-step/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: activeToken, index: 0, client: "app" }),
    }),
    {
      attachSession: () => ({ send: async () => ({ sessionId: "s-app-active", deliveryId: "del-active-1" }) }),
      from: () => ({ send: async () => ({ sessionId: "s-unused", deliveryId: "d-unused" }) }),
    } as never,
  ) as Response;
  assert.equal(activeClickRes.status, 202);
  const activeBody = await activeClickRes.json() as { messageId: string };
  const clickedEv = await captured.next();
  assert.equal(clickedEv.event, "waka_next_step_action");
  assert.equal(clickedEv.properties.channel, "web");
  assert.equal(clickedEv.properties.client, "app");
  assert.equal(clickedEv.properties.action, "clicked");

  const watchActiveRes = await Reflect.get(historyRoute, "handler")(
    new Request(`https://waka.test/eve/v1/web?watch=${encodeURIComponent(activeBody.messageId)}`),
    {} as never,
  ) as Response;
  const watchActiveJson = await watchActiveRes.json() as { pending?: string[] };
  assert.deepEqual(watchActiveJson.pending, [activeBody.messageId]);

  // 2. Ended session recovery with client: "app" also records Eve receipt before appending clicked message,
  // and persists clickedClient: "app" on the schedule record.
  const recoveredToken = generateNextStepToken();
  await saveNextStepActionSet({
    token: recoveredToken, orgId, memberId, userId, requesterName: "Ada", locale: "zh", channel: "web",
    conversationKey: webThread, replyId: "r-app-recover", sessionId: "s-app-gone",
    auth: memberAuth("waka-web", member, { webThreadId: webThread }),
    actions: [{
      kind: "schedule",
      label: "每个工作日 09:00 发到这里",
      message: "按每个工作日 09:00 设成定时",
      schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], minuteOfDay: 9 * 60, timeZone: "Asia/Shanghai", explicitTime: true, showTimeZone: false },
      requiresSpendConfirm: false,
    }],
  });

  const recoverClickRes = await Reflect.get(actionRoute, "handler")(
    new Request("https://waka.test/eve/v1/web/next-step/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: recoveredToken, index: 0, client: "app" }),
    }),
    {
      attachSession: () => ({ send: async () => { throw new SessionNotActiveError(); } }),
      from: () => ({ send: async () => ({ sessionId: "s-app-new", deliveryId: "del-recover-1" }) }),
    } as never,
  ) as Response;
  assert.equal(recoverClickRes.status, 202);
  const recoverBody = await recoverClickRes.json() as { messageId: string };
  const recoverClickedEv = await captured.next();
  assert.equal(recoverClickedEv.properties.channel, "web");
  assert.equal(recoverClickedEv.properties.client, "app");
  assert.equal(recoverClickedEv.properties.action, "clicked");
  assert.equal((await readNextStepActionSet(orgId, memberId, recoveredToken))?.clickedClient, "app");

  const watchRecoverRes = await Reflect.get(historyRoute, "handler")(
    new Request(`https://waka.test/eve/v1/web?watch=${encodeURIComponent(recoverBody.messageId)}`),
    {} as never,
  ) as Response;
  const watchRecoverJson = await watchRecoverRes.json() as { pending?: string[] };
  assert.deepEqual(watchRecoverJson.pending, [recoverBody.messageId]);
  await captured.none();
});
