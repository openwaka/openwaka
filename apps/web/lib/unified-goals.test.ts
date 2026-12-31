import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EventItem } from "@/lib/event-view-model";
import type { GoalSummary } from "@/lib/goals";
import type { ReminderItem } from "@/lib/state";
import {
  buildAutomationsOverview,
  buildUnifiedGoals,
  evaluateCheckboxClick,
  extractGoalDocLinks,
  filterOverviewRows,
  filterTeamGoals,
  groupGoalActivityByDay,
  isDeliveryFailureReason,
  isMissingSelectedRun,
  overviewEventResult,
  overviewGoalFallbackResultKey,
  resolveCreditsPauseKind,
  resolveModalReturnRowKeys,
  resolveRecurringTaskModalState,
  resolveTaskPauseState,
  resolveTeamBalanceState,
  teamOwners,
} from "./unified-goals";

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
  it("combines finite goals, recurring tasks, and event automations while excluding one-time reminders (E1)", () => {
    const result = buildUnifiedGoals({
      goals: [makeGoal({ id: "g1" })],
      reminders: [
        makeReminder({ id: "r_weekly" }),
        makeReminder({ id: "r_once", title: "Call Robin", schedule: { kind: "once", at: "2027-01-11T15:00" } }),
      ],
      events: [makeEvent({ id: "e1" })],
    });

    assert.equal(result.mine.active.length, 3);
    assert.deepEqual(
      result.mine.active.map((item) => item.id).sort(),
      ["e1", "g1", "r_weekly"],
    );
    assert.equal(result.mine.completed.length, 0);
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
    assert.equal(byId.get("g_access")?.waiting?.kind, "reconnect");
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

describe("buildAutomationsOverview", () => {
  it("places failing tasks first, normal tasks next, one-time reminders last, and omits finished one-time reminders (O1, O3, O4)", () => {
    const overview = buildAutomationsOverview({
      goals: [
        makeGoal({ id: "g_done", state: "done", endedAt: "2026-12-29T00:00:00.000Z" }),
      ],
      reminders: [
        makeReminder({ id: "r_ok", title: "Morning brief", createdAt: "2026-12-26T00:00:00.000Z" }),
        makeReminder({
          id: "r_fail",
          title: "Weekly sales report",
          createdAt: "2026-12-20T00:00:00.000Z",
          simulationHistory: [{
            id: "run_1", number: 1, trigger: "schedule", triggeredBy: null, durationMs: 1000,
            runAt: "2026-12-30T01:00:00.000Z", status: "failed", summary: "slack_channel_archived",
            reason: "slack_channel_archived", messages: [], files: [], channelUsed: "slack",
          }],
        }),
        makeReminder({ id: "r_once_active", title: "Call Robin", schedule: { kind: "once", at: "2027-01-11T15:00" }, nextRunAt: "2027-01-11T07:00:00.000Z" }),
        makeReminder({ id: "r_once_done", title: "Old reminder", schedule: { kind: "once", at: "2026-12-01T15:00" }, status: "completed" }),
        makeReminder({ id: "r_paused", title: "Paused task", status: "paused" }),
      ],
      events: [],
    });

    assert.deepEqual(overview.running.map((r) => r.id), ["r_fail", "r_ok", "r_once_active"]);
    assert.equal(overview.running[0]?.hasProblem, true);
    assert.equal(overview.running[2]?.kind, "once");
    assert.deepEqual(overview.stopped.map((r) => r.id).sort(), ["g_done", "r_paused"]);
    assert.equal(filterOverviewRows(overview.running, "robin").length, 1);
  });

  it("keeps goals paused for credits, access, owner left, or owner returned at the top of Running even when nextCheckAt is null", () => {
    const overview = buildAutomationsOverview({
      goals: [
        makeGoal({
          id: "g_credits",
          title: "Quarterly list",
          state: "paused",
          pausedFor: "credits",
          nextCheckAt: null,
          createdAt: "2026-12-28T00:00:00.000Z",
        }),
        makeGoal({
          id: "g_access",
          title: "Gmail follow-up",
          state: "paused",
          pausedFor: "access",
          nextCheckAt: null,
          createdAt: "2026-12-27T00:00:00.000Z",
        }),
        makeGoal({
          id: "g_left",
          title: "Former owner goal",
          mine: false,
          access: "team",
          takeOver: "left",
          state: "paused",
          pausedFor: "access",
          nextCheckAt: null,
          createdAt: "2026-12-26T00:00:00.000Z",
        }),
        makeGoal({
          id: "g_returned",
          title: "Returned owner goal",
          mine: true,
          takeOver: "returned",
          state: "paused",
          pausedFor: "access",
          nextCheckAt: null,
          createdAt: "2026-12-25T00:00:00.000Z",
        }),
        makeGoal({
          id: "g_normal",
          title: "Normal active goal",
          state: "active",
          pausedFor: null,
          nextCheckAt: "2027-01-02T01:00:00.000Z",
          createdAt: "2026-12-30T00:00:00.000Z",
        }),
      ],
      reminders: [
        makeReminder({ id: "r_ok", title: "Morning brief", createdAt: "2026-12-30T01:00:00.000Z" }),
      ],
      events: [],
    });

    const topFour = overview.running.slice(0, 4);
    assert.deepEqual(topFour.map((r) => r.id), ["g_credits", "g_access", "g_left", "g_returned"]);
    assert.ok(topFour.every((r) => r.hasProblem === true && r.nextRunAt === null && r.running === true));
    assert.deepEqual(overview.running.slice(4).map((r) => r.id), ["r_ok", "g_normal"]);
    assert.equal(overview.stopped.length, 0);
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

describe("overviewGoalFallbackResultKey", () => {
  it("uses ended labels instead of In progress when a finished, owner-completed, or stopped goal has no progress text", () => {
    assert.equal(overviewGoalFallbackResultKey({ state: "done", pausedFor: null }), "goalsDone");
    assert.equal(overviewGoalFallbackResultKey({ state: "paused", pausedFor: "owner" }), "goalsDone");
    assert.equal(overviewGoalFallbackResultKey({ state: "stopped", pausedFor: null }), "goalsStopped");
    assert.equal(overviewGoalFallbackResultKey({ state: "paused", pausedFor: "credits" }), "goalsPaused");
    assert.equal(overviewGoalFallbackResultKey({ state: "active", pausedFor: null }), "unifiedGoalsInProgress");
    assert.equal(overviewGoalFallbackResultKey({ state: "waiting", pausedFor: null }), "unifiedGoalsInProgress");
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

describe("owner-completed goals in overview", () => {
  it("uses goal_completed and goalsDone for owner-completed goals while keeping paused tasks as paused", () => {
    const ownerCompletedGoal = makeGoal({
      id: "g_owner_done",
      state: "paused",
      pausedFor: "owner",
      progress: null,
      nextCheckAt: null,
      endedAt: null,
    });
    const pausedTask = makeReminder({ id: "r_paused", status: "paused" });

    const overview = buildAutomationsOverview({
      goals: [ownerCompletedGoal],
      reminders: [pausedTask],
      events: [],
    });

    const goalRow = overview.stopped.find((row) => row.id === "g_owner_done");
    const taskRow = overview.stopped.find((row) => row.id === "r_paused");
    assert.equal(goalRow?.stoppedReason, "goal_completed");
    assert.equal(taskRow?.stoppedReason, "paused");
    assert.equal(overviewGoalFallbackResultKey(ownerCompletedGoal), "goalsDone");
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

    // When task is not yet in items (e.g. unloaded or missing), returns both schedule and event candidates cleanly.
    assert.deepEqual(
      resolveModalReturnRowKeys({ clickedKey: null, openGoalId: null, openTaskId: "unknown_task", items }),
      ["schedule:unknown_task", "event:unknown_task"],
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

describe("overviewEventResult", () => {
  it("shows a failed last run as failed after resuming cleared its error", () => {
    assert.deepEqual(overviewEventResult({ lastRun: { status: "failed", output: null } }), { output: null, key: "remindersRunStatusFailed", isError: true });
    assert.deepEqual(overviewEventResult({ lastRun: { status: "skipped", output: null } }), { output: null, key: "eventNothingToSend", isError: false });
    assert.deepEqual(overviewEventResult({ lastRun: { status: "completed", output: "3 orders" } }), { output: "3 orders", key: "remindersRunStatusCompleted", isError: false });
    assert.equal(overviewEventResult({ lastRun: null }).key, "remindersRunStatusCompleted");
  });
});

describe("system-paused automations stay in Active / Running across list, modal, and overview", () => {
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

    // 7) One-time reminder with pausedFor stays in Overview Running with hasProblem=true (never excluded from list, stays out of /goals)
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
      reminders: [deliveryFailed, creatorLeftAdmin, unknownPausedFor, nonManagerTask, missingFieldPaused, onceSystemPaused],
      events: [eventFailed, eventDisconnectedAndFailed, eventUserPaused],
    });
    assert.deepEqual(
      new Set(lists.mine.active.map((item) => item.id)),
      new Set(["rem_deliv", "rem_unknown", "evt_fail3", "evt_disc3"]),
    );
    assert.deepEqual(
      new Set(lists.mine.completed.map((item) => item.id)),
      new Set(["rem_user_undef", "evt_user_paused"]),
    );
    assert.deepEqual(
      new Set(lists.team.active.map((item) => item.id)),
      new Set(["rem_left_admin", "rem_nomgr"]),
    );

    // Verify Automations Overview placement (all system-paused tasks including one-time stay in Running with hasProblem=true)
    const overview = buildAutomationsOverview({
      goals: [],
      reminders: [deliveryFailed, creatorLeftAdmin, unknownPausedFor, missingFieldPaused, onceSystemPaused, onceUserPaused],
      events: [eventFailed, eventDisconnectedAndFailed, eventUserPaused],
    });
    const runningById = new Map(overview.running.map((row) => [row.id, row]));
    for (const id of ["rem_deliv", "rem_left_admin", "rem_unknown", "once_deliv", "evt_fail3", "evt_disc3"]) {
      assert.equal(runningById.get(id)?.running, true, `${id} should stay in overview Running`);
      assert.equal(runningById.get(id)?.hasProblem, true, `${id} should be marked hasProblem in overview`);
    }
    assert.equal(runningById.has("once_user"), false, "user-paused one-time reminder omitted from overview");
    assert.deepEqual(
      new Set(overview.stopped.map((row) => row.id)),
      new Set(["rem_user_undef", "evt_user_paused"]),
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
