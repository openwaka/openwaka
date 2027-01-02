import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { unifiedGoalsSince } from "@/lib/feature-flags";
import type { EventItem } from "@/lib/event-view-model";
import type { GoalSummary } from "@/lib/goals";
import type { ReminderItem } from "@/lib/state";
import {
  buildUnifiedGoals,
  evaluateCheckboxClick,
  extractGoalDocLinks,
  filterTeamGoals,
  findWaitingMessageId,
  matchWaitingAssistantMessage,
  groupGoalActivityByDay,
  isDeliveryFailureReason,
  isMissingSelectedRun,
  isOnceUnconfirmedRun,
  isWebOriginatedGoal,
  onceIsUpcoming,
  resolveCreditsPauseKind,
  resolveGoalLegacyRedirect,
  resolveModalReturnRowKeys,
  resolveNewGoalLegacyRedirect,
  resolveRecurringTaskModalState,
  resolveTaskPauseState,
  resolveTeamBalanceState,
  taskDiscussion,
  teamOwners,
  wasOnceReminded,
} from "./unified-goals";

it("only offers private discussions for the creator's live web tasks", () => {
  const task = makeReminder({ id: "scheduled", mine: true, channel: "web", visibility: "org" });
  assert.equal(taskDiscussion(task), "discuss-scheduled");
  assert.equal(taskDiscussion({ ...task, status: "completed" }), taskDiscussion(task));
  assert.equal(taskDiscussion({ ...task, mine: false }), null);
  assert.equal(taskDiscussion({ ...task, status: "cancelled" }), null);
  for (const channel of ["slack", "teams", "telegram", "whatsapp", "imessage"] as const) {
    assert.equal(taskDiscussion({ ...task, channel }), null);
  }
});

function makeGoal(overrides: Partial<GoalSummary> = {}): GoalSummary {
  return {
    id: "goal_1",
    app: "web",
    mine: true,
    access: "owner",
    owner: { name: "Alex", userId: "user_1" },
    visibility: "personal",
    waitingSince: null,
    steps: { done: 2, total: 5 },
    title: "Book 10 interviews",
    state: "active",
    pausedFor: null,
    progress: "Booked 4 / 10",
    nextCheckAt: "2026-12-31T09:00:00.000Z",
    createdAt: "2026-12-20T09:00:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function makeReminder(overrides: Partial<ReminderItem> = {}): ReminderItem {
  return {
    id: "rem_1",
    title: "Weekly sales report",
    instruction: "Summarize weekly sales",
    schedule: { kind: "weekly", time: "09:00", weekdays: [1] },
    timeZone: "Asia/Shanghai",
    channel: "web",
    chatId: null,
    chatType: null,
    visibility: "personal",
    contextMode: "task",
    aisaBudgetMicros: null,
    createdBy: { id: "user_1", name: "Alex", image: null },
    mine: true,
    canManage: true,
    runCount: 3,
    status: "active",
    nextRunAt: "2027-01-04T01:00:00.000Z",
    weeklyFrom: null,
    createdAt: "2026-12-25T09:00:00.000Z",
    simulationHistory: [],
    ...overrides,
  };
}

function makeEvent(overrides: Partial<EventItem> = {}): EventItem {
  return {
    id: "evt_1",
    title: "Big order alert",
    instruction: "Alert when an order exceeds 10k",
    filterDescription: null,
    handlerType: "agent",
    scriptSource: null,
    deliveryChannel: "web",
    deliveryPlatform: null,
    deliverySlackChannel: null,
    createdBy: { id: "user_1", name: "Alex", image: null },
    mine: true,
    visibility: "personal",
    status: "active",
    createdAt: "2026-12-26T09:00:00.000Z",
    consecutiveFailures: 0,
    lastRunAt: null,
    lastRun: null,
    lastError: null,
    canManage: true,
    source: {
      id: "src_1",
      name: "Gmail · alex@example.com",
      kind: "app",
      appTriggerId: "gmail.on_message_received",
      appTriggerConfig: null,
      lastCheckAt: null,
      connectionId: "conn_1",
      missingSubscription: false,
      lastEventAt: null,
      lastError: null,
      slackChannelId: null,
      canManage: true,
    },
    ...overrides,
  };
}

describe("buildUnifiedGoals", () => {
  it("combines finite goals, recurring tasks, event automations, and one-time reminders (E1)", () => {
    const now = new Date("2027-01-01T00:00:00.000Z");
    const result = buildUnifiedGoals({
      goals: [makeGoal({ id: "g1" })],
      reminders: [
        makeReminder({ id: "r_weekly" }),
        makeReminder({
          id: "r_once",
          title: "Call Robin",
          schedule: { kind: "once", at: "2027-01-11T15:00" },
          nextRunAt: "2027-01-11T07:00:00.000Z",
        }),
      ],
      events: [makeEvent({ id: "e1" })],
      now,
    });

    assert.equal(result.mine.active.length, 4);
    assert.deepEqual(
      result.mine.active.map((item) => item.id).sort(),
      ["e1", "g1", "r_once", "r_weekly"],
    );
    const onceItem = result.mine.active.find((item) => item.id === "r_once");
    assert.equal(onceItem?.kind, "once");
    assert.equal(onceItem?.canComplete, true);
    assert.equal(result.mine.completed.length, 0);
  });

  it("handles one-time reminder lifecycle: executed/reminded, failed/unproven stays active forever and clearable via cancel, pause/undo reversible while upcoming, blocked once past", () => {
    const now = new Date("2027-02-01T00:00:00.000Z");

    // 1. Executed & delivered with durationMs -> Completed, wasOnceReminded=true, cannot reopen
    const onceReminded = makeReminder({
      id: "once_ok",
      title: "Call Robin",
      schedule: { kind: "once", at: "2027-01-04T15:00" },
      status: "completed",
      nextRunAt: null,
      simulationHistory: [{
        id: "run_ok", number: 1, trigger: "schedule", triggeredBy: null, durationMs: 1200,
        runAt: "2027-01-04T07:00:00.000Z", status: "delivered", summary: "", reason: null,
        messages: ["Time to call Robin"], files: [], channelUsed: "web",
      }],
    });
    assert.equal(wasOnceReminded(onceReminded), true);
    const okState = resolveTaskPauseState({ kind: "reminder", reminder: onceReminded }, now);
    assert.equal(okState.inProgress, false);
    assert.equal(okState.canReopen, false);
    assert.equal(okState.reopenBlockedReason, "once_past");

    // 2. Executed & failed (even >7 days old!) -> stays In progress, clearable via cancel (no Undo), never "Reminded"
    const onceFailedOld = makeReminder({
      id: "once_fail_old",
      title: "Send invoice",
      schedule: { kind: "once", at: "2027-01-02T15:00" },
      status: "completed",
      nextRunAt: null,
      simulationHistory: [{
        id: "run_fail", number: 1, trigger: "schedule", triggeredBy: null, durationMs: 900,
        runAt: "2027-01-02T07:00:00.000Z", status: "failed", summary: "whatsapp_window_closed",
        reason: "whatsapp_window_closed", messages: [], files: [], channelUsed: "whatsapp",
      }],
    });
    assert.equal(wasOnceReminded(onceFailedOld), false);
    const failState = resolveTaskPauseState({ kind: "reminder", reminder: onceFailedOld }, now);
    assert.equal(failState.inProgress, true);
    assert.equal(failState.waiting?.kind, "delivery");
    assert.equal(failState.canComplete, true);
    assert.equal(failState.completeViaCancel, true);
    assert.equal(failState.canResume, false);
    assert.equal(failState.canReopen, false);

    // 3. Message gone (status: "unknown"), finishedAt null (durationMs: null), awaiting_reply, running -> all stay In progress, never "Reminded"
    const onceMessageGone = makeReminder({
      id: "once_gone",
      schedule: { kind: "once", at: "2027-01-03T15:00" },
      status: "completed",
      nextRunAt: null,
      simulationHistory: [{
        id: "run_gone", number: 1, trigger: "schedule", triggeredBy: null, durationMs: null,
        runAt: "2027-01-03T07:00:00.000Z", status: "unknown", summary: "", reason: null,
        messages: [], files: [], channelUsed: "web",
      }],
    });
    const onceNoFinishTime = makeReminder({
      id: "once_no_finish",
      schedule: { kind: "once", at: "2027-01-03T15:00" },
      status: "completed",
      nextRunAt: null,
      simulationHistory: [{
        id: "run_nf", number: 1, trigger: "schedule", triggeredBy: null, durationMs: null,
        runAt: "2027-01-03T07:00:00.000Z", status: "delivered", summary: "", reason: null,
        messages: ["Sent"], files: [], channelUsed: "web",
      }],
    });
    const onceAwaitingReply = makeReminder({
      id: "once_wa",
      schedule: { kind: "once", at: "2027-01-03T15:00" },
      status: "completed",
      nextRunAt: null,
      simulationHistory: [{
        id: "run_wa", number: 1, trigger: "schedule", triggeredBy: null, durationMs: null,
        runAt: "2027-01-03T07:00:00.000Z", status: "awaiting_reply", summary: "whatsapp_awaiting_reply",
        reason: "whatsapp_awaiting_reply", messages: [], files: [], channelUsed: "whatsapp",
      }],
    });
    const onceRunning = makeReminder({
      id: "once_running",
      schedule: { kind: "once", at: "2027-02-01T07:59" },
      status: "completed",
      nextRunAt: null,
      simulationHistory: [{
        id: "run_run", number: 1, trigger: "schedule", triggeredBy: null, durationMs: null,
        runAt: "2027-01-31T23:59:00.000Z", status: "running", summary: "", reason: null,
        messages: [], files: [], channelUsed: "web",
      }],
    });
    for (const r of [onceMessageGone, onceNoFinishTime, onceAwaitingReply, onceRunning]) {
      assert.equal(wasOnceReminded(r), false, `${r.id} must never read Reminded`);
      assert.equal(isOnceUnconfirmedRun(r.simulationHistory[0]), true, `${r.id} must be unconfirmed`);
      const st = resolveTaskPauseState({ kind: "reminder", reminder: r }, now);
      assert.equal(st.inProgress, true, `${r.id} stays In progress`);
      assert.equal(st.canResume, false, `${r.id} never restarts`);
      assert.equal(st.canReopen, false, `${r.id} never reopens`);
    }
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: onceAwaitingReply }, now).waiting?.kind, "delivery");
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: onceRunning }, now).waiting, null);
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: onceRunning }, now).sending, true);

    // A run has no outcome while it works. After half an hour its result needs a look, but time alone never makes it a failure.
    const ranFor = (minutes: number, run: Partial<ReminderItem["simulationHistory"][number]> = {}) => {
      const state = resolveTaskPauseState({ kind: "reminder", reminder: makeReminder({
        ...onceMessageGone,
        simulationHistory: [{ ...onceMessageGone.simulationHistory[0]!, runAt: new Date(now.getTime() - minutes * 60_000).toISOString(), ...run }],
      }) }, now);
      assert.deepEqual([state.inProgress, state.canResume, state.canReopen], [true, false, false], "never restarts by itself");
      if (minutes >= 30) assert.equal(state.sending, false);
      return state.waiting?.kind ?? null;
    };
    const second = 1 / 60;
    assert.deepEqual([1, 30 - second, 30, 30 + second, 24 * 60].map((minutes) => ranFor(minutes)),
      [null, null, "run_unconfirmed", "run_unconfirmed", "run_unconfirmed"]);
    // A run that pauses for more work keeps going past the half hour. One that waits for the recipient or was refused says so.
    assert.equal(ranFor(31, { status: "awaiting_continuation" }), null);
    assert.equal(ranFor(30, { status: "running" }), "run_unconfirmed");
    assert.equal(ranFor(31, { status: "awaiting_reply", reason: "whatsapp_awaiting_reply" }), "delivery");
    assert.equal(ranFor(1, { status: "failed", reason: "model_failed" }), "run_failed");
    assert.equal(ranFor(1, { status: "missed" }), "run_failed");
    assert.equal(ranFor(1, { status: "completed", durationMs: 1000, reason: "approval_required" }), "run_failed");
    assert.equal(ranFor(1, { reason: "slack_delivery_unknown" }), "delivery");

    // 4. Cleared failed one-off (cancelled after failure) -> Completed, never "Reminded"
    const onceClearedFailed = makeReminder({ ...onceFailedOld, id: "once_cleared", status: "cancelled" });
    assert.equal(wasOnceReminded(onceClearedFailed), false);
    const clearedState = resolveTaskPauseState({ kind: "reminder", reminder: onceClearedFailed }, now);
    assert.equal(clearedState.inProgress, false);
    assert.equal(clearedState.canReopen, false);
    assert.equal(clearedState.reopenBlockedReason, "once_past");

    // 5. User-paused upcoming one-off -> Completed, CAN reopen (time not passed), not "Reminded"
    const oncePausedFuture = makeReminder({
      id: "once_paused_future",
      schedule: { kind: "once", at: "2027-03-01T15:00" },
      status: "paused",
      pausedFor: null,
      nextRunAt: null,
    });
    assert.equal(onceIsUpcoming(oncePausedFuture, now), true);
    assert.equal(wasOnceReminded(oncePausedFuture), false);
    const pfState = resolveTaskPauseState({ kind: "reminder", reminder: oncePausedFuture }, now);
    assert.equal(pfState.inProgress, false);
    assert.equal(pfState.canReopen, true);
    assert.equal(pfState.reopenBlockedReason, null);

    // 6. User-paused past one-off -> Completed, CANNOT reopen, reopenBlockedReason="once_past"
    const oncePausedPast = makeReminder({
      id: "once_paused_past",
      schedule: { kind: "once", at: "2027-01-15T15:00" },
      status: "paused",
      pausedFor: null,
      nextRunAt: null,
    });
    assert.equal(onceIsUpcoming(oncePausedPast, now), false);
    const ppState = resolveTaskPauseState({ kind: "reminder", reminder: oncePausedPast }, now);
    assert.equal(ppState.inProgress, false);
    assert.equal(ppState.canReopen, false);
    assert.equal(ppState.reopenBlockedReason, "once_past");

    // 7. System-paused one-off: stays In progress; canResume only while upcoming
    const onceSysPausedPast = makeReminder({
      id: "once_sys_past",
      schedule: { kind: "once", at: "2027-01-15T15:00" },
      status: "paused",
      pausedFor: "delivery_failed",
      nextRunAt: null,
    });
    const spPast = resolveTaskPauseState({ kind: "reminder", reminder: onceSysPausedPast }, now);
    assert.equal(spPast.inProgress, true);
    assert.equal(spPast.canResume, false);
    assert.equal(spPast.canComplete, true);
  });

  it("maps goal origin source and Slack URL into UnifiedGoalItem and searchText", () => {
    const result = buildUnifiedGoals({
      goals: [
        makeGoal({
          id: "g_slack",
          app: "slack",
          source: { app: "slack", channelName: "sales" },
          slackUrl: "https://team.slack.com/archives/C1/p1",
        }),
        makeGoal({
          id: "g_teams",
          app: "web",
          source: { app: "teams" },
        }),
      ],
      reminders: [],
      events: [],
    });
    const slackItem = result.mine.active.find((item) => item.id === "g_slack");
    const teamsItem = result.mine.active.find((item) => item.id === "g_teams");
    assert.deepEqual(slackItem?.source, { app: "slack", channelName: "sales" });
    assert.equal(slackItem?.sourceUrl, "https://team.slack.com/archives/C1/p1");
    assert.ok(slackItem?.searchText.includes("#sales"));
    assert.deepEqual(teamsItem?.source, { app: "teams" });
    assert.equal(teamsItem?.sourceUrl, null);
  });

  it("places owner-paused/completed goals (pausedFor: owner) and tasks into Completed and allows reopening (E2)", () => {
    const result = buildUnifiedGoals({
      goals: [
        makeGoal({ id: "g_paused", state: "paused", pausedFor: "owner" }),
        makeGoal({ id: "g_done", state: "done", endedAt: "2026-12-29T10:00:00.000Z" }),
        makeGoal({ id: "g_stopped", state: "stopped", endedAt: "2026-12-28T10:00:00.000Z" }),
      ],
      reminders: [makeReminder({ id: "r_paused", status: "paused" })],
      events: [makeEvent({ id: "e_paused", status: "paused" })],
    });

    assert.equal(result.mine.active.length, 0);
    assert.equal(result.mine.completed.length, 5);
    const byId = new Map(result.mine.completed.map((item) => [item.id, item]));
    assert.equal(byId.get("g_paused")?.canReopen, true);
    assert.equal(byId.get("g_paused")?.waiting, null);
    assert.equal(byId.get("g_done")?.canReopen, true);
    assert.equal(byId.get("g_stopped")?.canReopen, false);
    assert.equal(byId.get("r_paused")?.canReopen, true);
    assert.equal(byId.get("e_paused")?.canReopen, true);
  });

  it("keeps system-paused goals (credits, access, takeOver) in Active with matching waiting hints (ST4, E3)", () => {
    const result = buildUnifiedGoals({
      goals: [
        makeGoal({ id: "g_credits", state: "paused", pausedFor: "credits", capped: true, waitingSince: "2026-12-30T01:00:00.000Z" }),
        makeGoal({ id: "g_access", state: "paused", pausedFor: "access", waitingSince: "2026-12-30T02:00:00.000Z" }),
        makeGoal({
          id: "g_left",
          mine: false,
          access: "team",
          takeOver: "left",
          state: "paused",
          // Backend returns pausedFor: "access" when takeOver is set; takeOver must win over reconnect.
          pausedFor: "access",
          waitingSince: "2026-12-29T23:00:00.000Z",
          owner: { name: "Former", userId: "user_9" },
        }),
      ],
      reminders: [],
      events: [
        makeEvent({
          id: "e_disconnected",
          status: "paused",
          source: {
            ...makeEvent().source,
            connectionId: null,
            lastError: "expired",
          },
        }),
      ],
    });

    assert.equal(result.mine.completed.length, 0);
    assert.equal(result.mine.active.length, 4);
    const byId = new Map(result.mine.active.map((item) => [item.id, item]));
    assert.equal(byId.get("g_credits")?.waiting?.kind, "credits");
    assert.equal(byId.get("g_credits")?.waiting?.tone, "warning");
    assert.equal(byId.get("g_access")?.waiting?.kind, "access_lost");
    assert.equal(byId.get("g_access")?.waiting?.tone, "danger");
    assert.equal(byId.get("g_left")?.waiting?.kind, "takeover");
    assert.equal(byId.get("g_left")?.canComplete, false);
    assert.equal(byId.get("e_disconnected")?.waiting?.kind, "reconnect");
    assert.equal(byId.get("e_disconnected")?.waiting?.tone, "danger");
  });

  it("hides handover-replaced old goals from the list", () => {
    const result = buildUnifiedGoals({
      goals: [
        makeGoal({ id: "g_old", state: "stopped", replacedBy: "g_new" }),
        makeGoal({ id: "g_new", state: "active" }),
      ],
      reminders: [],
      events: [],
    });

    assert.deepEqual(result.mine.active.map((i) => i.id), ["g_new"]);
    assert.equal(result.mine.completed.length, 0);
  });

  it("sorts active items with longest-waiting first and remaining newest-created first (L4)", () => {
    const result = buildUnifiedGoals({
      goals: [
        makeGoal({ id: "g_wait_newer", state: "waiting", waitingFor: "Q2", waitingSince: "2026-12-30T08:00:00.000Z", createdAt: "2026-12-20T00:00:00.000Z" }),
        makeGoal({ id: "g_wait_older", state: "waiting", waitingFor: "Q1", waitingSince: "2026-12-29T08:00:00.000Z", createdAt: "2026-12-25T00:00:00.000Z" }),
        makeGoal({ id: "g_active_old", state: "active", createdAt: "2026-12-10T00:00:00.000Z" }),
        makeGoal({ id: "g_active_new", state: "active", createdAt: "2026-12-28T00:00:00.000Z" }),
      ],
      reminders: [
        makeReminder({ id: "r_mid", createdAt: "2026-12-22T00:00:00.000Z" }),
      ],
      events: [],
    });

    assert.deepEqual(
      result.mine.active.map((item) => item.id),
      ["g_wait_older", "g_wait_newer", "g_active_new", "r_mid", "g_active_old"],
    );
  });

  it("routes team-visible colleague goals and tasks to the Team tab and keeps own org tasks in Mine", () => {
    const result = buildUnifiedGoals({
      goals: [
        makeGoal({ id: "g_own_org", mine: true, visibility: "org" }),
        makeGoal({ id: "g_colleague", mine: false, access: "team", visibility: "org", owner: { name: "Lin", userId: "u2" }, state: "waiting", waitingFor: "Pick venue" }),
      ],
      reminders: [
        makeReminder({ id: "r_own_org", mine: true, visibility: "org" }),
        makeReminder({ id: "r_colleague", mine: false, visibility: "org", createdBy: { id: "u3", name: "Zhou", image: null }, canManage: false }),
      ],
      events: [],
    });

    assert.deepEqual(result.mine.active.map((i) => i.id).sort(), ["g_own_org", "r_own_org"]);
    assert.deepEqual(result.team.active.map((i) => i.id), ["g_colleague", "r_colleague"]);
    assert.equal(result.team.active[0]?.waiting?.tone, "muted");
    assert.equal(result.team.active[0]?.waiting?.forOwner, "Lin");
    assert.equal(result.team.active[0]?.canComplete, false);
  });
});

describe("teamOwners and filterTeamGoals", () => {
  it("extracts distinct owners and filters by text and multiple selected owners (T2)", () => {
    const { team } = buildUnifiedGoals({
      goals: [
        makeGoal({ id: "g1", mine: false, access: "team", title: "Client Salon", progress: "18 / 30 confirmed", owner: { name: "Xu Ning", userId: "u1" } }),
        makeGoal({ id: "g2", mine: false, access: "participant", title: "Renew 5 contracts", progress: "3 / 5 signed", owner: { name: "Zhou Hang", userId: "u2" } }),
        makeGoal({ id: "g3", mine: false, access: "team", title: "Onboarding deck", progress: "3 / 6 done", owner: { name: "Lin Yue", userId: "u3" } }),
      ],
      reminders: [],
      events: [],
    });

    assert.deepEqual(teamOwners(team.active), [
      { id: "u3", name: "Lin Yue" },
      { id: "u1", name: "Xu Ning" },
      { id: "u2", name: "Zhou Hang" },
    ]);

    assert.deepEqual(
      filterTeamGoals(team.active, { query: "", ownerIds: new Set(["u1", "u2"]) }).map((i) => i.id).sort(),
      ["g1", "g2"],
    );
    assert.deepEqual(
      filterTeamGoals(team.active, { query: "18 / 30", ownerIds: new Set() }).map((i) => i.id),
      ["g1"],
    );
    assert.deepEqual(
      filterTeamGoals(team.active, { query: "Zhou", ownerIds: new Set() }).map((i) => i.id),
      ["g2"],
    );
  });
});

describe("unifiedGoalsSince", () => {
  it("resolves per-team timestamps, * fallback, team override over *, and ignores invalid entries", () => {
    const env = {
      WAKA_UNIFIED_GOALS_SINCE: "team_a=2027-01-01T00:00:00Z, team_b=2027-01-10T08:30:00+08:00, *=2027-01-15T00:00:00Z",
    };
    assert.equal(unifiedGoalsSince("team_a", env)?.toISOString(), "2027-01-01T00:00:00.000Z");
    assert.equal(unifiedGoalsSince("team_b", env)?.toISOString(), "2027-01-10T00:30:00.000Z");
    assert.equal(unifiedGoalsSince("team_c", env)?.toISOString(), "2027-01-15T00:00:00.000Z");

    // Team's own invalid entry wins over * and hides nothing for that team.
    assert.equal(
      unifiedGoalsSince("team_a", { WAKA_UNIFIED_GOALS_SINCE: "team_a=not-a-date,*=2027-01-15T00:00:00Z" }),
      null,
    );
    // Rolled-over calendar date is rejected.
    assert.equal(
      unifiedGoalsSince("team_a", { WAKA_UNIFIED_GOALS_SINCE: "team_a=2027-02-30T00:00:00Z" }),
      null,
    );
    // Missing timezone offset is rejected.
    assert.equal(
      unifiedGoalsSince("team_a", { WAKA_UNIFIED_GOALS_SINCE: "team_a=2027-01-01T00:00:00" }),
      null,
    );
    // Unset hides nothing.
    assert.equal(unifiedGoalsSince("team_a", {}), null);
  });
});

describe("extractGoalDocLinks", () => {
  it("extracts deduplicated Setall Doc links from goal result and logs", () => {
    const links = extractGoalDocLinks({
      result: "Summary ready: [Interview Schedule](/p/doc_1) and https://example.com/p/doc_2",
      log: [
        { at: "2026-12-30T00:00:00.000Z", text: "Updated [Interview Schedule](/p/doc_1)" },
        { at: "2026-12-29T00:00:00.000Z", text: "Created /p/doc_3 for customer list" },
      ],
    });

    assert.deepEqual(links, [
      { docId: "doc_1", title: "Interview Schedule", href: "/p/doc_1" },
      { docId: "doc_3", title: "doc_3", href: "/p/doc_3" },
    ]);
  });
});

describe("goals that wait for a person", () => {
  it("keep waiting for the answer or approval however long it takes", () => {
    for (const minutes of [29, 31, 24 * 60]) {
      const now = new Date("2027-01-05T12:00:00.000Z");
      const waitingSince = new Date(now.getTime() - minutes * 60_000).toISOString();
      const { mine } = buildUnifiedGoals({
        goals: [
          makeGoal({ id: "asks", state: "waiting", waitingFor: "Which city?", waitingSince }),
          makeGoal({ id: "approves", state: "waiting", waitingFor: "Publish it?", approval: true, waitingSince }),
        ],
        reminders: [], events: [], now,
      });
      assert.deepEqual(Object.fromEntries(mine.active.map((item) => [item.id, item.waiting?.kind])), { asks: "answer", approves: "approval" });
    }
  });
});

describe("isDeliveryFailureReason and failure waiting hints", () => {
  it("classifies channel/send failure codes as delivery and non-delivery failures as run_failed", () => {
    assert.equal(isDeliveryFailureReason("whatsapp_send_failed http=502"), true);
    assert.equal(isDeliveryFailureReason("slack_task_audience_unavailable"), true);
    assert.equal(isDeliveryFailureReason("channel_not_connected"), true);
    assert.equal(isDeliveryFailureReason("teams_delivery_unknown"), true);

    assert.equal(isDeliveryFailureReason("model_failed"), false);
    assert.equal(isDeliveryFailureReason("execute_failed"), false);
    assert.equal(isDeliveryFailureReason("model_timeout"), false);
    assert.equal(isDeliveryFailureReason(null), false);

    const result = buildUnifiedGoals({
      goals: [],
      reminders: [
        makeReminder({
          id: "r_delivery",
          title: "Weekly sales report",
          simulationHistory: [{
            id: "run_d", number: 1, trigger: "schedule", triggeredBy: null, durationMs: 1000,
            runAt: "2026-12-30T01:00:00.000Z", status: "failed", summary: "slack_task_audience_unavailable",
            reason: "slack_task_audience_unavailable", messages: [], files: [], channelUsed: "slack",
          }],
        }),
        makeReminder({
          id: "r_model",
          title: "Daily digest",
          simulationHistory: [{
            id: "run_m", number: 1, trigger: "schedule", triggeredBy: null, durationMs: 1000,
            runAt: "2026-12-30T02:00:00.000Z", status: "failed", summary: "model_failed",
            reason: "model_failed", messages: [], files: [], channelUsed: "web",
          }],
        }),
      ],
      events: [
        makeEvent({ id: "e_delivery", lastError: "imessage_send_failed", lastRunAt: "2026-12-30T03:00:00.000Z" }),
        makeEvent({ id: "e_run", lastError: "execute_failed", lastRunAt: "2026-12-30T04:00:00.000Z" }),
      ],
    });

    const byId = new Map(result.mine.active.map((item) => [item.id, item]));
    assert.equal(byId.get("r_delivery")?.waiting?.kind, "delivery");
    assert.equal(byId.get("r_model")?.waiting?.kind, "run_failed");
    assert.equal(byId.get("e_delivery")?.waiting?.kind, "delivery");
    assert.equal(byId.get("e_run")?.waiting?.kind, "run_failed");
  });
});

describe("groupGoalActivityByDay", () => {
  it("sorts days strictly descending even when the waiting item is older than the newest log, and places waiting first within its day (D4)", () => {
    const groups = groupGoalActivityByDay({
      logs: [
        { at: "2026-12-29T06:00:00.000Z", text: "Sent first batch of invites" },
        { at: "2026-12-30T04:00:00.000Z", text: "Confirmed 2 interviews" },
        { at: "2026-12-30T02:00:00.000Z", text: "Followed up with Mina" },
      ],
      waiting: {
        at: "2026-12-29T04:00:00.000Z",
        text: "Waiting for your answer: Robin is only free Saturday",
        tone: "warning",
      },
      timeZone: "Asia/Shanghai",
      locale: "zh",
    });

    assert.deepEqual(groups.map((g) => g.dayKey), ["2026-12-30", "2026-12-29"]);
    assert.deepEqual(groups[0]?.entries.map((e) => e.text), ["Confirmed 2 interviews", "Followed up with Mina"]);
    assert.deepEqual(groups[1]?.entries.map((e) => e.text), [
      "Waiting for your answer: Robin is only free Saturday",
      "Sent first batch of invites",
    ]);
    assert.equal(groups[1]?.entries[0]?.waiting, true);
  });
});

describe("teamBalance hints on active and credits-paused goals", () => {
  it("marks active goals with a team_credits waiting hint when team balance is depleted so they do not look normally running", () => {
    const result = buildUnifiedGoals({
      goals: [
        makeGoal({ id: "g_reopened", state: "active", pausedFor: null, mine: true }),
        makeGoal({ id: "g_colleague", state: "active", pausedFor: null, mine: false, visibility: "org", owner: { name: "Xu Ning", userId: "u2" } }),
        makeGoal({ id: "g_done", state: "done", pausedFor: null, mine: true }),
      ],
      reminders: [],
      events: [],
      teamBalance: "depleted",
    });

    assert.equal(result.mine.active.length, 1);
    assert.equal(result.mine.active[0]?.waiting?.kind, "team_credits");
    assert.equal(result.mine.active[0]?.waiting?.tone, "warning");
    assert.equal(result.team.active[0]?.waiting?.kind, "team_credits");
    assert.equal(result.team.active[0]?.waiting?.tone, "muted");
    assert.equal(result.mine.completed[0]?.waiting, null);
  });

  it("classifies pausedFor=credits into own cap, team depleted, team restored, and suppresses flash while balance is unknown", () => {
    // Own cap reached via detail credits (or summary capped=true) always reports "credits", even while balance loads.
    assert.equal(
      resolveCreditsPauseKind({ pausedFor: "credits", credits: { used: 500, cap: 500 } }, "unknown"),
      "credits",
    );
    assert.equal(
      resolveCreditsPauseKind({ pausedFor: "credits", capped: true }, "available"),
      "credits",
    );

    // Uncapped goal paused for credits: unknown balance returns null (no flash), depleted -> team_credits, available -> team_credits_ready.
    assert.equal(
      resolveCreditsPauseKind({ pausedFor: "credits", credits: { used: 100, cap: 500 } }, "unknown"),
      null,
    );
    assert.equal(resolveCreditsPauseKind({ pausedFor: "credits" }, "unknown"), null);
    assert.equal(resolveCreditsPauseKind({ pausedFor: "credits" }, "depleted"), "team_credits");
    assert.equal(resolveCreditsPauseKind({ pausedFor: "credits" }, "available"), "team_credits_ready");
    assert.equal(resolveCreditsPauseKind({ pausedFor: "access" }, "available"), null);

    // Verify buildUnifiedGoals surfaces all three states accurately for owners and muted for colleagues.
    const ownCap = makeGoal({ id: "g_cap", state: "paused", pausedFor: "credits", capped: true, nextCheckAt: null, mine: true });
    const teamDepletedMine = makeGoal({ id: "g_team_mine", state: "paused", pausedFor: "credits", nextCheckAt: null, mine: true });
    const teamDepletedColleague = makeGoal({
      id: "g_team_col",
      state: "paused",
      pausedFor: "credits",
      nextCheckAt: null,
      mine: false,
      visibility: "org",
      owner: { name: "Xu Ning", userId: "u2" },
    });

    const whileLoading = buildUnifiedGoals({
      goals: [ownCap, teamDepletedMine],
      reminders: [],
      events: [],
      teamBalance: "unknown",
    });
    assert.equal(whileLoading.mine.active.find((item) => item.id === "g_cap")?.waiting?.kind, "credits");
    assert.equal(whileLoading.mine.active.find((item) => item.id === "g_team_mine")?.waiting, null);

    const whenDepleted = buildUnifiedGoals({
      goals: [ownCap, teamDepletedMine, teamDepletedColleague],
      reminders: [],
      events: [],
      teamBalance: "depleted",
    });
    assert.equal(whenDepleted.mine.active.find((item) => item.id === "g_cap")?.waiting?.kind, "credits");
    assert.equal(whenDepleted.mine.active.find((item) => item.id === "g_team_mine")?.waiting?.kind, "team_credits");
    assert.equal(whenDepleted.team.active.find((item) => item.id === "g_team_col")?.waiting?.kind, "team_credits");
    assert.equal(whenDepleted.team.active.find((item) => item.id === "g_team_col")?.waiting?.tone, "muted");

    const whenRestored = buildUnifiedGoals({
      goals: [ownCap, teamDepletedMine, teamDepletedColleague],
      reminders: [],
      events: [],
      teamBalance: "available",
    });
    assert.equal(whenRestored.mine.active.find((item) => item.id === "g_cap")?.waiting?.kind, "credits");
    assert.equal(whenRestored.mine.active.find((item) => item.id === "g_team_mine")?.waiting?.kind, "team_credits_ready");
    assert.equal(whenRestored.mine.active.find((item) => item.id === "g_team_mine")?.waiting?.tone, "warning");
    assert.equal(whenRestored.team.active.find((item) => item.id === "g_team_col")?.waiting?.kind, "team_credits_ready");
    assert.equal(whenRestored.team.active.find((item) => item.id === "g_team_col")?.waiting?.tone, "muted");
    assert.equal(whenRestored.team.active.find((item) => item.id === "g_team_col")?.waiting?.forOwner, "Xu Ning");
  });
});

describe("isMissingSelectedRun", () => {
  it("only reports a missing run after runs have loaded and the requested run id is absent", () => {
    const runs = [{ id: "run_1" }, { id: "run_2" }];
    // While loading (runs is null/undefined) or no run requested -> false
    assert.equal(isMissingSelectedRun("run_missing", null), false);
    assert.equal(isMissingSelectedRun("run_missing", undefined), false);
    assert.equal(isMissingSelectedRun(null, runs), false);
    assert.equal(isMissingSelectedRun("", runs), false);
    // Existing run -> false
    assert.equal(isMissingSelectedRun("run_2", runs), false);
    // Missing run after load -> true (including when run history is empty)
    assert.equal(isMissingSelectedRun("run_missing", runs), true);
    assert.equal(isMissingSelectedRun("run_missing", []), true);
  });
});

describe("resolveRecurringTaskModalState", () => {
  it("shows loading skeleton while events load, retryable error on load failure, and only falls through to schedule once events loaded", () => {
    const evt = makeEvent({ id: "evt_1" });

    // While event list is still loading, do not query /reminders yet (prevents "Not found" flash on refresh).
    assert.deepEqual(
      resolveRecurringTaskModalState({ taskId: "evt_1", events: [], eventsLoading: true, eventsError: null }),
      { kind: "loading" },
    );

    // If event list fails to load, surface a retryable error rather than "Not found".
    assert.deepEqual(
      resolveRecurringTaskModalState({ taskId: "evt_1", events: [], eventsLoading: false, eventsError: new Error("network") }),
      { kind: "error" },
    );

    // Once loaded, matching event opens EventTaskModal directly.
    assert.deepEqual(
      resolveRecurringTaskModalState({ taskId: "evt_1", events: [evt], eventsLoading: false, eventsError: null }),
      { kind: "event", event: evt },
    );

    // Once loaded without a matching event, fall through to ScheduledTaskModal.
    assert.deepEqual(
      resolveRecurringTaskModalState({ taskId: "rem_1", events: [evt], eventsLoading: false, eventsError: null }),
      { kind: "schedule" },
    );
  });
});

describe("evaluateCheckboxClick double-click guard", () => {
  it("ignores rapid second click at the same spot for both complete and reopen while allowing keyboard and ~1s sequential clicks", () => {
    // First pointer click on active row A at (120, 260) -> allowed
    const first = evaluateCheckboxClick(null, { detail: 1, x: 120, y: 260, section: "active", now: 1_000 });
    assert.equal(first.ignore, false);

    // Second click of double-click (detail=2) 80ms later landing on shifted row B -> ignored
    const dbl = evaluateCheckboxClick(first.next, { detail: 2, x: 120, y: 260, section: "active", now: 1_080 });
    assert.equal(dbl.ignore, true);

    // Rapid follow-up click even if browser resets detail=1 on the newly shifted button 180ms later -> ignored
    const shifted = evaluateCheckboxClick(first.next, { detail: 1, x: 122, y: 262, section: "active", now: 1_180 });
    assert.equal(shifted.ignore, true);

    // Normal sequential click ~1s later at the exact same spot -> allowed
    const sequential = evaluateCheckboxClick(first.next, { detail: 1, x: 120, y: 260, section: "active", now: 2_000 });
    assert.equal(sequential.ignore, false);

    // Keyboard activation (Space / Enter, detail=0) immediately after -> allowed
    const kbd = evaluateCheckboxClick(first.next, { detail: 0, x: 0, y: 0, section: "active", now: 1_050 });
    assert.equal(kbd.ignore, false);

    // Same double-click guard applies to Completed -> Reopen
    const reopenFirst = evaluateCheckboxClick(null, { detail: 1, x: 120, y: 520, section: "completed", now: 5_000 });
    assert.equal(reopenFirst.ignore, false);
    const reopenSecond = evaluateCheckboxClick(reopenFirst.next, { detail: 1, x: 120, y: 520, section: "completed", now: 5_150 });
    assert.equal(reopenSecond.ignore, true);
  });
});

describe("team_credits_ready omitted from goal modal activity", () => {
  it("omits team_credits_ready from activity timeline entries while keeping other waiting hints", () => {
    const logs = [{ at: "2026-12-30T08:00:00.000Z", text: "Sent outreach batch" }];

    const readyGroups = groupGoalActivityByDay({
      logs,
      waiting: {
        kind: "team_credits_ready",
        at: "2026-12-30T10:00:00.000Z",
        text: "团队积分已补上，点这里继续",
        tone: "warning",
      },
      timeZone: "Asia/Shanghai",
      locale: "zh",
    });
    assert.equal(readyGroups.length, 1);
    assert.deepEqual(readyGroups[0]?.entries.map((e) => e.text), ["Sent outreach batch"]);

    const answerGroups = groupGoalActivityByDay({
      logs,
      waiting: {
        kind: "answer",
        at: "2026-12-30T10:00:00.000Z",
        text: "等你回答：是否继续",
        tone: "warning",
      },
      timeZone: "Asia/Shanghai",
      locale: "zh",
    });
    assert.equal(answerGroups[0]?.entries[0]?.waiting, true);
    assert.equal(answerGroups[0]?.entries[0]?.text, "等你回答：是否继续");
  });
});

describe("team balance load failure fallback", () => {
  it("uses stale balance when available, explains paused goals on cold error, and never flags running goals on error", () => {
    // Stale data wins over a background refresh error.
    assert.equal(
      resolveTeamBalanceState({ billingEnabled: true, orgId: "org_1", balanceMicros: "50000000", error: new Error("timeout") }),
      "available",
    );
    assert.equal(
      resolveTeamBalanceState({ billingEnabled: true, orgId: "org_1", balanceMicros: "0", error: new Error("timeout") }),
      "depleted",
    );

    // Cold error (no cached data) returns "error", while loading still returns "unknown".
    assert.equal(
      resolveTeamBalanceState({ billingEnabled: true, orgId: "org_1", balanceMicros: undefined, error: undefined }),
      "unknown",
    );
    const errorState = resolveTeamBalanceState({
      billingEnabled: true,
      orgId: "org_1",
      balanceMicros: undefined,
      error: new Error("network"),
    });
    assert.equal(errorState, "error");

    // On cold error, a credits-paused goal still explains team credits, whereas an active running goal is NOT flagged.
    const pausedForTeamCredits = makeGoal({ id: "g_paused_team", state: "paused", pausedFor: "credits", nextCheckAt: null });
    const runningGoal = makeGoal({ id: "g_running", state: "active", pausedFor: null });
    assert.equal(resolveCreditsPauseKind(pausedForTeamCredits, errorState), "team_credits");

    const lists = buildUnifiedGoals({
      goals: [pausedForTeamCredits, runningGoal],
      reminders: [],
      events: [],
      teamBalance: errorState,
    });
    assert.equal(lists.mine.active.find((item) => item.id === "g_paused_team")?.waiting?.kind, "team_credits");
    assert.equal(lists.mine.active.find((item) => item.id === "g_running")?.waiting, null);
  });
});

describe("resolveModalReturnRowKeys", () => {
  it("keeps clicked key when present and resolves goal, schedule, and event row keys from URL params after reload", () => {
    const items = [
      { key: "goal:g1", id: "g1", kind: "goal" as const },
      { key: "schedule:r1", id: "r1", kind: "schedule" as const },
      { key: "event:e1", id: "e1", kind: "event" as const },
    ];

    // Normal click without refresh keeps the clicked key.
    assert.deepEqual(
      resolveModalReturnRowKeys({ clickedKey: "goal:g1", openGoalId: "g1", openTaskId: null, items }),
      ["goal:g1"],
    );

    // After reload / direct URL open (?goal=g1), clickedKey is null -> resolves goal:g1.
    assert.deepEqual(
      resolveModalReturnRowKeys({ clickedKey: null, openGoalId: "g1", openTaskId: null, items }),
      ["goal:g1"],
    );

    // After reload / direct URL open (?task=r1 or ?task=e1) -> resolves schedule or event key.
    assert.deepEqual(
      resolveModalReturnRowKeys({ clickedKey: null, openGoalId: null, openTaskId: "r1", items }),
      ["schedule:r1"],
    );
    assert.deepEqual(
      resolveModalReturnRowKeys({ clickedKey: null, openGoalId: null, openTaskId: "e1", items }),
      ["event:e1"],
    );

    // When task is not yet in items (e.g. unloaded or missing), returns schedule, once, and event candidates cleanly.
    assert.deepEqual(
      resolveModalReturnRowKeys({ clickedKey: null, openGoalId: null, openTaskId: "unknown_task", items }),
      ["schedule:unknown_task", "once:unknown_task", "event:unknown_task"],
    );

    // Neither clicked nor URL param -> empty list (caller falls back safely without throwing).
    assert.deepEqual(
      resolveModalReturnRowKeys({ clickedKey: null, openGoalId: null, openTaskId: null, items }),
      [],
    );
  });
});

describe("resolveCreditsPauseKind on active goals when team balance is depleted", () => {
  it("returns team_credits only for running active goals when balance is depleted, never on loading/error or non-active goals", () => {
    // Active running goal with depleted team credits -> team_credits (shared by list, modal, and overview).
    assert.equal(resolveCreditsPauseKind({ state: "active", pausedFor: null }, "depleted"), "team_credits");

    // Loading, error, or available balance must never flag a running goal as out of credits.
    assert.equal(resolveCreditsPauseKind({ state: "active", pausedFor: null }, "unknown"), null);
    assert.equal(resolveCreditsPauseKind({ state: "active", pausedFor: null }, "error"), null);
    assert.equal(resolveCreditsPauseKind({ state: "active", pausedFor: null }, "available"), null);

    // Completed, stopped, waiting, owner-paused, or access-paused goals are unaffected.
    assert.equal(resolveCreditsPauseKind({ state: "done", pausedFor: null }, "depleted"), null);
    assert.equal(resolveCreditsPauseKind({ state: "stopped", pausedFor: null }, "depleted"), null);
    assert.equal(resolveCreditsPauseKind({ state: "waiting", pausedFor: null }, "depleted"), null);
    assert.equal(resolveCreditsPauseKind({ state: "paused", pausedFor: "owner" }, "depleted"), null);
    assert.equal(resolveCreditsPauseKind({ state: "paused", pausedFor: "access" }, "depleted"), null);
  });
});

describe("system-paused automations stay in Active across list and modal", () => {
  it("classifies event failure auto-pause, delivery_failed, creator_left, unknown pausedFor, user-paused, disconnected priority, one-time reminders, permissions, and post-action transitions", () => {
    // 1) Event paused with consecutiveFailures >= 3 -> Active / Running, event_failures, manager can Resume & Mark complete
    const eventFailed = makeEvent({
      id: "evt_fail3",
      status: "paused",
      consecutiveFailures: 3,
      lastError: "Webhook 500",
      canManage: true,
      mine: true,
    });
    const evtRes = resolveTaskPauseState({ kind: "event", event: eventFailed });
    assert.equal(evtRes.inProgress, true);
    assert.equal(evtRes.systemPause, "event_failures");
    assert.equal(evtRes.waiting?.kind, "event_failures");
    assert.equal(evtRes.waiting?.tone, "warning");
    assert.equal(evtRes.canResume, true);
    assert.equal(evtRes.canComplete, true);
    assert.equal(evtRes.canReopen, false);

    // Disconnected app takes priority over consecutiveFailures >= 3 and keeps existing reconnect behavior (no resume/complete).
    const eventDisconnectedAndFailed = makeEvent({
      id: "evt_disc3",
      status: "paused",
      consecutiveFailures: 4,
      canManage: true,
      mine: true,
      source: { ...makeEvent().source, connectionId: null, lastError: "expired" },
    });
    const discRes = resolveTaskPauseState({ kind: "event", event: eventDisconnectedAndFailed });
    assert.equal(discRes.inProgress, true);
    assert.equal(discRes.systemPause, "reconnect");
    assert.equal(discRes.waiting?.kind, "reconnect");
    assert.equal(discRes.waiting?.tone, "danger");
    assert.equal(discRes.canResume, false);
    assert.equal(discRes.canComplete, false);
    assert.equal(discRes.canReopen, false);

    // An app that lost access but is still attached needs reconnecting while active. Marking it complete sticks.
    const accessLost = { ...makeEvent().source, connectionId: "conn_1", lastError: "expired" };
    const accessActive = resolveTaskPauseState({ kind: "event", event: makeEvent({ status: "active", canManage: true, mine: true, source: accessLost }) });
    assert.equal(accessActive.systemPause, "reconnect");
    assert.equal(accessActive.canComplete, true);
    const accessCompleted = resolveTaskPauseState({ kind: "event", event: makeEvent({ status: "paused", consecutiveFailures: 0, canManage: true, mine: true, source: accessLost }) });
    assert.equal(accessCompleted.inProgress, false);
    assert.equal(accessCompleted.waiting, null);
    assert.equal(accessCompleted.canReopen, true);

    // Reconnecting the account pauses a running automation. It stays in progress until someone resumes or completes it.
    const reconnected = makeEvent({ status: "paused", pausedFor: "reconnected", canManage: true, mine: true, source: { ...accessLost, missingSubscription: true } });
    const reconnectedRes = resolveTaskPauseState({ kind: "event", event: reconnected });
    assert.equal(reconnectedRes.inProgress, true);
    assert.equal(reconnectedRes.waiting?.kind, "reconnected");
    assert.deepEqual([reconnectedRes.canResume, reconnectedRes.canComplete], [true, true]);
    const pausedBefore = resolveTaskPauseState({ kind: "event", event: { ...reconnected, pausedFor: null } });
    assert.deepEqual([pausedBefore.inProgress, pausedBefore.canReopen], [false, true]);

    // 2) Scheduled task paused with delivery_failed -> Active / Running, manager can Resume & Mark complete
    const deliveryFailed = makeReminder({
      id: "rem_deliv",
      status: "paused",
      pausedFor: "delivery_failed",
      canManage: true,
      mine: true,
    });
    const delivRes = resolveTaskPauseState({ kind: "reminder", reminder: deliveryFailed });
    assert.equal(delivRes.inProgress, true);
    assert.equal(delivRes.systemPause, "delivery_failed");
    assert.equal(delivRes.waiting?.kind, "delivery_failed");
    assert.equal(delivRes.waiting?.tone, "warning");
    assert.equal(delivRes.canResume, true);
    assert.equal(delivRes.canComplete, true);
    assert.equal(delivRes.canReopen, false);

    // 3) Scheduled task paused with creator_left:
    //    - Admin (canManage=true, mine=false): can Mark complete, CANNOT Resume (would be paused again)
    //    - Creator returned (canManage=true, mine=true): can Resume AND Mark complete
    const creatorLeftAdmin = makeReminder({
      id: "rem_left_admin",
      status: "paused",
      pausedFor: "creator_left",
      canManage: true,
      mine: false,
      visibility: "org",
    });
    const leftAdminRes = resolveTaskPauseState({ kind: "reminder", reminder: creatorLeftAdmin });
    assert.equal(leftAdminRes.inProgress, true);
    assert.equal(leftAdminRes.systemPause, "creator_left");
    assert.equal(leftAdminRes.waiting?.kind, "creator_left");
    assert.equal(leftAdminRes.waiting?.tone, "warning");
    assert.equal(leftAdminRes.canResume, false);
    assert.equal(leftAdminRes.canComplete, true);
    assert.equal(leftAdminRes.canReopen, false);

    const creatorLeftOwner = makeReminder({
      id: "rem_left_owner",
      status: "paused",
      pausedFor: "creator_left",
      canManage: true,
      mine: true,
    });
    const leftOwnerRes = resolveTaskPauseState({ kind: "reminder", reminder: creatorLeftOwner });
    assert.equal(leftOwnerRes.canResume, true);
    assert.equal(leftOwnerRes.canComplete, true);

    // 4) Unknown pausedFor value -> stays in Active / Running as auto_paused (never misclassified as completed)
    const unknownPausedFor = makeReminder({
      id: "rem_unknown",
      status: "paused",
      pausedFor: "future_system_reason",
      canManage: true,
      mine: true,
    });
    const unknownRes = resolveTaskPauseState({ kind: "reminder", reminder: unknownPausedFor });
    assert.equal(unknownRes.inProgress, true);
    assert.equal(unknownRes.systemPause, "auto_paused");
    assert.equal(unknownRes.waiting?.kind, "auto_paused");
    assert.equal(unknownRes.canResume, true);
    assert.equal(unknownRes.canComplete, true);

    // 5) Non-manager (canManage=false) sees muted gray hint and zero actions
    const nonManagerTask = makeReminder({
      id: "rem_nomgr",
      status: "paused",
      pausedFor: "delivery_failed",
      canManage: false,
      mine: false,
      visibility: "org",
    });
    const nonMgrRes = resolveTaskPauseState({ kind: "reminder", reminder: nonManagerTask });
    assert.equal(nonMgrRes.inProgress, true);
    assert.equal(nonMgrRes.waiting?.kind, "delivery_failed");
    assert.equal(nonMgrRes.waiting?.tone, "muted");
    assert.equal(nonMgrRes.canResume, false);
    assert.equal(nonMgrRes.canComplete, false);
    assert.equal(nonMgrRes.canReopen, false);

    // 6) Missing pausedFor field (undefined) or explicit null -> user-paused, stays in Completed with canReopen
    const missingFieldPaused = makeReminder({ id: "rem_user_undef", status: "paused", canManage: true, mine: true });
    delete missingFieldPaused.pausedFor;
    const nullPaused = makeReminder({ id: "rem_user_null", status: "paused", pausedFor: null, canManage: true, mine: true });
    const eventUserPaused = makeEvent({ id: "evt_user_paused", status: "paused", consecutiveFailures: 0, canManage: true, mine: true });
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: missingFieldPaused }).inProgress, false);
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: missingFieldPaused }).canReopen, true);
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: nullPaused }).inProgress, false);
    assert.equal(resolveTaskPauseState({ kind: "event", event: eventUserPaused }).inProgress, false);
    assert.equal(resolveTaskPauseState({ kind: "event", event: eventUserPaused }).canReopen, true);

    // 7) One-time reminder with pausedFor stays in Active; user-paused upcoming one-time moves to Completed
    const onceSystemPaused = makeReminder({
      id: "once_deliv",
      schedule: { kind: "once", at: "2027-01-02T15:00" },
      status: "paused",
      pausedFor: "delivery_failed",
      canManage: true,
      mine: true,
    });
    const onceUserPaused = makeReminder({
      id: "once_user",
      schedule: { kind: "once", at: "2027-01-02T15:00" },
      status: "paused",
      pausedFor: null,
      canManage: true,
      mine: true,
    });

    // Verify Unified List placement (Mine & Team)
    const lists = buildUnifiedGoals({
      goals: [],
      reminders: [deliveryFailed, creatorLeftAdmin, unknownPausedFor, nonManagerTask, missingFieldPaused, onceSystemPaused, onceUserPaused],
      events: [eventFailed, eventDisconnectedAndFailed, eventUserPaused],
      now: new Date("2027-01-01T00:00:00.000Z"),
    });
    assert.deepEqual(
      new Set(lists.mine.active.map((item) => item.id)),
      new Set(["rem_deliv", "rem_unknown", "once_deliv", "evt_fail3", "evt_disc3"]),
    );
    assert.deepEqual(
      new Set(lists.mine.completed.map((item) => item.id)),
      new Set(["rem_user_undef", "once_user", "evt_user_paused"]),
    );
    assert.deepEqual(
      new Set(lists.team.active.map((item) => item.id)),
      new Set(["rem_left_admin", "rem_nomgr"]),
    );

    // 8) Post-action destinations:
    //    - After Resume ({ status: "active", pausedFor: null / consecutiveFailures: 0 }) -> Active without waiting hint
    //    - After Mark complete ({ status: "paused", pausedFor: null / consecutiveFailures: 0 }) -> Completed with canReopen=true
    const afterResumeRem = makeReminder({ ...deliveryFailed, status: "active", pausedFor: null });
    const afterCompleteRem = makeReminder({ ...deliveryFailed, status: "paused", pausedFor: null });
    const afterResumeEvt = makeEvent({ ...eventFailed, status: "active", consecutiveFailures: 0, lastError: null });
    const afterCompleteEvt = makeEvent({ ...eventFailed, status: "paused", consecutiveFailures: 0 });
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: afterResumeRem }).inProgress, true);
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: afterResumeRem }).systemPause, null);
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: afterCompleteRem }).inProgress, false);
    assert.equal(resolveTaskPauseState({ kind: "reminder", reminder: afterCompleteRem }).canReopen, true);
    assert.equal(resolveTaskPauseState({ kind: "event", event: afterResumeEvt }).inProgress, true);
    assert.equal(resolveTaskPauseState({ kind: "event", event: afterResumeEvt }).systemPause, null);
    assert.equal(resolveTaskPauseState({ kind: "event", event: afterCompleteEvt }).inProgress, false);
    assert.equal(resolveTaskPauseState({ kind: "event", event: afterCompleteEvt }).canReopen, true);
  });
});

describe("isWebOriginatedGoal and resolveGoalLegacyRedirect", () => {
  it("distinguishes web-initiated goals from Slack and Teams origins", () => {
    assert.equal(isWebOriginatedGoal(makeGoal({ app: "web", source: undefined })), true);
    assert.equal(isWebOriginatedGoal(makeGoal({ app: "slack", source: { app: "slack", channelName: "sales" } })), false);
    assert.equal(isWebOriginatedGoal(makeGoal({ app: "slack", source: undefined })), false);
    assert.equal(isWebOriginatedGoal(makeGoal({ app: "web", source: { app: "teams" } })), false);
    assert.equal(isWebOriginatedGoal(null), false);
  });

  it("redirects legacy /goals/{id} links while preserving query params and avoiding dead ends for non-web goals", () => {
    // Web-initiated waiting goal -> modal + side chat + focus=waiting, preserving ?org= and ?from= and #hash
    assert.equal(
      resolveGoalLegacyRedirect(
        { id: "g_web", app: "web", state: "waiting" },
        "org=org_1&from=email",
        "#q1",
      ),
      "/goals?org=org_1&from=email&goal=g_web&chat=g_web&focus=waiting#q1",
    );

    // Web-initiated active (non-waiting) goal -> modal + side chat without focus=waiting
    assert.equal(
      resolveGoalLegacyRedirect(
        { id: "g_web", app: "web", state: "active" },
        "org=org_1",
      ),
      "/goals?org=org_1&goal=g_web&chat=g_web",
    );

    // Slack goal WITH permalink -> modal only (modal has direct Slack link)
    assert.equal(
      resolveGoalLegacyRedirect(
        { id: "g_slack", app: "slack", source: { app: "slack", channelName: "sales" }, state: "waiting", slackUrl: "https://team.slack.com/archives/C1/p1" },
        "org=org_1",
      ),
      "/goals?org=org_1&goal=g_slack",
    );

    // Slack goal WITHOUT permalink -> stay on /goals/{id} (null) so no dead end
    assert.equal(
      resolveGoalLegacyRedirect(
        { id: "g_slack_nolink", app: "slack", source: { app: "slack" }, state: "waiting", slackUrl: null },
        "org=org_1",
      ),
      null,
    );

    // Teams goal (no external link) -> stay on /goals/{id} (null) so existing web answer path is preserved
    assert.equal(
      resolveGoalLegacyRedirect(
        { id: "g_teams", app: "web", source: { app: "teams" }, state: "waiting" },
        "org=org_1",
      ),
      null,
    );

    // Handover-replaced goal -> replacement goal preserving query params and hash
    assert.equal(
      resolveGoalLegacyRedirect(
        { id: "g_old", app: "web", state: "stopped", replacedBy: "g_new" },
        "org=org_1&from=email",
        "#anchor",
      ),
      "/goals/g_new?org=org_1&from=email#anchor",
    );
  });
});

describe("findWaitingMessageId", () => {
  it("resolves the same waiting message ID from open prompts, waitingFor text, synthetic messages, and clears when no longer waiting", () => {
    const baseAt = Date.parse("2026-12-31T10:00:00.000Z");
    const messages = [
      { id: "m1", role: "user", text: "Book 10 customer interviews", at: baseAt - 60_000 },
      { id: "m2", role: "assistant", text: "Robin is only free on Saturday at 14:00. Should I book Saturday?", at: baseAt },
    ];

    // Open prompt card wins
    assert.equal(
      findWaitingMessageId({
        messages,
        goal: { state: "waiting", waitingFor: "Robin only free on Saturday", waitingSince: "2026-12-31T10:00:00.000Z" },
        openPromptIndex: 1,
        locale: "en",
      }),
      "m2",
    );

    // Text match on waitingFor when no structured prompt card
    assert.equal(
      findWaitingMessageId({
        messages,
        goal: { state: "waiting", waitingFor: "Robin is only free on Saturday", waitingSince: "2026-12-31T10:00:00.000Z" },
        openPromptIndex: -1,
        locale: "en",
      }),
      "m2",
    );

    // An approved plan can name the question in a step. The message that asks it wins, and without one it is unsaid.
    const plan = { id: "plan", role: "assistant", text: "Interview outline. Ask which customers to interview", at: baseAt - 20_000, plan: true };
    const asking = { waitingFor: "which customers to interview", waitingSince: "2026-12-31T10:00:00.000Z", locale: "en" as const };
    assert.equal(
      findWaitingMessageId({
        messages: [plan, { id: "asks", role: "assistant", text: "Started. Which kind of customers should I interview?", at: baseAt + 5_000 }],
        goal: { state: "waiting", ...asking }, openPromptIndex: -1, locale: "en",
      }),
      "asks",
    );
    assert.equal(matchWaitingAssistantMessage({ messages: [plan], ...asking }).unsaid, true);

    // The same question, asked and answered seconds before this wait, is not the one that waits now.
    const earlier = [
      { id: "old", role: "assistant", text: "Which customers to interview?", at: baseAt - 40_000 },
      { id: "answer", role: "user", text: "Paying ones", at: baseAt - 20_000 },
    ];
    assert.equal(
      findWaitingMessageId({
        messages: [...earlier, { id: "new", role: "assistant", text: "Which of them should I start with?", at: baseAt - 2_000 }],
        goal: { state: "waiting", ...asking }, openPromptIndex: -1, locale: "en",
      }),
      "new",
    );
    assert.equal(matchWaitingAssistantMessage({ messages: earlier, ...asking }).unsaid, true);

    // Synthetic "goal" message fallback when unsaid
    assert.equal(
      findWaitingMessageId({
        messages: [...messages, { id: "goal", role: "assistant", text: "Which venue?", at: baseAt + 1000 }],
        goal: { state: "waiting", waitingFor: "Different wording", waitingSince: "2026-12-31T10:00:00.000Z" },
        openPromptIndex: -1,
        locale: "en",
      }),
      "goal",
    );

    // Once answered (state !== "waiting" and no open prompt), returns null so highlight clears immediately
    assert.equal(
      findWaitingMessageId({
        messages,
        goal: { state: "active", waitingFor: null, waitingSince: null },
        openPromptIndex: -1,
        locale: "en",
      }),
      null,
    );
  });
});

describe("resolveNewGoalLegacyRedirect and pinnedGoalId", () => {
  it("redirects legacy /goals/new and /goals/new?talk= links while preserving other query params and hash", () => {
    assert.equal(resolveNewGoalLegacyRedirect("", ""), "/goals?chat=new");
    const validTalk = "goal-abcdefghijklmnopqrstuvwxyz1234";
    assert.equal(
      resolveNewGoalLegacyRedirect(`?talk=${validTalk}&from=activity&org=acme`, "#plan"),
      `/goals?talk=${validTalk}&from=activity&org=acme&chat=new#plan`,
    );
    assert.equal(
      resolveNewGoalLegacyRedirect("?talk=not-valid&from=email&goal=old", ""),
      "/goals?from=email&chat=new",
    );
  });

  it("pins a newly created goal to row 1 of mine.active even when waiting goals exist (L8)", () => {
    const waitingGoal = makeGoal({
      id: "g-wait",
      title: "Waiting goal",
      state: "waiting",
      waitingFor: "Confirm time",
      waitingSince: "2026-12-28T00:00:00.000Z",
      createdAt: "2026-12-28T00:00:00.000Z",
    });
    const freshGoal = makeGoal({
      id: "g-new",
      title: "Fresh goal",
      state: "active",
      createdAt: "2026-12-31T00:00:00.000Z",
    });
    const normal = buildUnifiedGoals({ goals: [waitingGoal, freshGoal], reminders: [], events: [] });
    assert.equal(normal.mine.active[0]?.id, "g-wait");
    const pinned = buildUnifiedGoals({ goals: [waitingGoal, freshGoal], reminders: [], events: [], pinnedGoalId: "g-new" });
    assert.equal(pinned.mine.active[0]?.id, "g-new");
  });
});
