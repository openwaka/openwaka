import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EventItem } from "@/lib/event-view-model";
import type { GoalSummary } from "@/lib/goals";
import type { ReminderItem } from "@/lib/state";
import {
  buildAutomationsOverview,
  buildUnifiedGoals,
  extractGoalDocLinks,
  filterOverviewRows,
  filterTeamGoals,
  groupGoalActivityByDay,
  isDeliveryFailureReason,
  resolveRecurringTaskModalState,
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
        makeGoal({ id: "g_credits", state: "paused", pausedFor: "credits", waitingSince: "2026-12-30T01:00:00.000Z" }),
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
  it("extracts deduplicated Waka Doc links from goal result and logs", () => {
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

describe("teamOutOfCredits hint on active/reopened goals", () => {
  it("marks active goals with a team_credits waiting hint when team balance is depleted so they do not look normally running", () => {
    const result = buildUnifiedGoals({
      goals: [
        makeGoal({ id: "g_reopened", state: "active", pausedFor: null, mine: true }),
        makeGoal({ id: "g_colleague", state: "active", pausedFor: null, mine: false, visibility: "org", owner: { name: "Xu Ning", userId: "u2" } }),
        makeGoal({ id: "g_done", state: "done", pausedFor: null, mine: true }),
      ],
      reminders: [],
      events: [],
      teamOutOfCredits: true,
    });

    assert.equal(result.mine.active.length, 1);
    assert.equal(result.mine.active[0]?.waiting?.kind, "team_credits");
    assert.equal(result.mine.active[0]?.waiting?.tone, "warning");
    assert.equal(result.team.active[0]?.waiting?.kind, "team_credits");
    assert.equal(result.team.active[0]?.waiting?.tone, "muted");
    assert.equal(result.mine.completed[0]?.waiting, null);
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
