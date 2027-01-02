import { nextSlotAfter } from "@waka/db/reminder-schedule";
import { runInProgress, runNotSent } from "@waka/db/turn-outcome";

import { reasonParts } from "@/lib/channel-view";
import { sourceState, type EventItem } from "@/lib/event-view-model";
import { dateLabel, dayKey, headline, plain } from "@/lib/goal-days";
import { isGoalConversation } from "@/lib/goal-draft";
import type { GoalDetail, GoalSummary } from "@/lib/goals";
import type { Locale } from "@/lib/locale";
import { isChannelProblem, isFailing, latestRunProblem } from "@/lib/reminder-view-model";
import type { ReminderItem, SimulationRecord } from "@/lib/state";

type UnifiedGoalKind = "goal" | "schedule" | "once" | "event";
export type UnifiedGoalStatus = "active" | "completed";

type WaitingReasonKind =
  | "answer"
  | "approval"
  | "credits"
  | "team_credits"
  | "team_credits_ready"
  | "delivery"
  | "run_failed"
  | "run_unconfirmed"
  | "event_failures"
  | "delivery_failed"
  | "creator_left"
  | "auto_paused"
  | "access_lost"
  | "reconnect"
  | "reconnected"
  | "takeover"
  | "takeover_returned";

export type TeamBalanceState = "unknown" | "error" | "depleted" | "available";

/**
 * Resolve team credit balance state:
 * - Prefer cached/stale balance data even if a background refresh errored.
 * - Return `"error"` only when no balance data is available and the fetch failed (so paused goals still explain why).
 * - Return `"unknown"` only while the initial load is still in flight (so paused goals do not flash the wrong copy).
 */
export function resolveTeamBalanceState(input: {
  billingEnabled: boolean;
  orgId: string | null | undefined;
  balanceMicros: unknown;
  error: unknown;
}): TeamBalanceState {
  if (!input.billingEnabled) return "available";
  if (!input.orgId) return "unknown";
  if (typeof input.balanceMicros === "string") {
    try {
      return BigInt(input.balanceMicros) <= BigInt(0) ? "depleted" : "available";
    } catch {
      return "error";
    }
  }
  return input.error ? "error" : "unknown";
}

/**
 * Shared credit-waiting classifier across the unified list, goal modal, and automations overview:
 * - For `pausedFor === "credits"`: own cap reached -> `"credits"`, balance loading -> `null` (no flash),
 *   balance depleted or cold fetch error -> `"team_credits"`, balance available -> `"team_credits_ready"`.
 * - For running goals (`state === "active"` with no `pausedFor`): only returns `"team_credits"` when team
 *   balance is known depleted (never on loading/error, and never on ended/waiting/paused goals).
 */
export function resolveCreditsPauseKind(
  goal: Pick<GoalSummary, "pausedFor" | "capped"> & { state?: GoalSummary["state"]; credits?: GoalDetail["credits"] },
  teamBalance: TeamBalanceState,
): "credits" | "team_credits" | "team_credits_ready" | null {
  if (goal.pausedFor === "credits") {
    const ownCapReached = goal.credits ? goal.credits.used >= goal.credits.cap : Boolean(goal.capped);
    if (ownCapReached) return "credits";
    if (teamBalance === "unknown") return null;
    return teamBalance === "depleted" || teamBalance === "error" ? "team_credits" : "team_credits_ready";
  }
  if (goal.state === "active" && !goal.pausedFor && teamBalance === "depleted") {
    return "team_credits";
  }
  return null;
}

const DELIVERY_FAILURE_CODES = new Set([
  "whatsapp_window_closed",
  "slack_task_audience_unavailable",
  "slack_unavailable",
  "slack_preview_requires_member",
  "teams_recipient_unavailable",
  "send_failed",
]);

/**
 * Distinguish delivery failures (channel disconnected / message could not be sent) from general run failures
 * (model error, script failure, timeout, etc.) strictly by stable reason code — never by matching localized prose.
 */
export function isDeliveryFailureReason(reason: string | null | undefined): boolean {
  const code = reasonParts(reason).code;
  if (!code) return false;
  if (isChannelProblem(reason) || DELIVERY_FAILURE_CODES.has(code)) return true;
  return code.endsWith("_send_failed") || code.endsWith("_delivery_unknown");
}

export type WaitingHint = {
  kind: WaitingReasonKind;
  tone: "warning" | "danger" | "muted";
  detail: string | null;
  since: string | null;
  /** Set when waiting on a colleague (shown muted on the Team tab). */
  forOwner?: string | null;
};

type TaskSystemPauseKind =
  | "reconnect"
  | "reconnected"
  | "event_failures"
  | "delivery_failed"
  | "creator_left"
  | "auto_paused";

type TaskPauseResolution = {
  /** True when the task belongs in "In progress". */
  inProgress: boolean;
  /** Non-null when paused automatically by the system (never treated as user-completed). */
  systemPause: TaskSystemPauseKind | null;
  waiting: WaitingHint | null;
  canResume: boolean;
  canComplete: boolean;
  sending?: boolean;
  /** True when marking complete must cancel the reminder (failed completed one-off) instead of pausing, with no Undo. */
  completeViaCancel?: boolean;
  canReopen: boolean;
  /** Non-null when a completed one-time reminder cannot be reopened because its scheduled time has already passed. */
  reopenBlockedReason?: "once_past" | null;
};

/** True when a one-time reminder's scheduled slot is still in the future (matches server editReminder). */
export function onceIsUpcoming(
  reminder: Pick<ReminderItem, "schedule" | "timeZone">,
  now = new Date(),
): boolean {
  if (reminder.schedule?.kind !== "once" || !reminder.schedule.at) return false;
  return nextSlotAfter({ kind: "once", at: reminder.schedule.at }, reminder.timeZone, now) !== null;
}

/** The scheduled run of a one-time reminder, if recorded. */
export function onceScheduledRun<T extends { trigger: string }>(
  reminder: { simulationHistory: readonly T[] },
): T | null {
  return reminder.simulationHistory.find((run) => run.trigger === "schedule") ?? reminder.simulationHistory[0] ?? null;
}

/** Longest a run may stay without an outcome before it counts as interrupted. */
const RUN_SETTLE_MS = 30 * 60_000;

/** A run has no outcome until its turn ends, so a recent one without a reason is still working. */
export function runUnderway(run: Pick<SimulationRecord, "status" | "reason" | "runAt">, now: Date): boolean {
  return (runInProgress(run.status) || (run.status === "unknown" && !run.reason)) &&
    now.getTime() - Date.parse(run.runAt) < RUN_SETTLE_MS;
}

/** True when a one-time reminder's scheduled run failed, missed, was not confirmed delivered, lacks a proven finish time, was blocked, or is still pending/running. */
export function isOnceUnconfirmedRun(run: Pick<SimulationRecord, "status" | "reason" | "durationMs" | "taskOutcome"> | null | undefined): boolean {
  if (!run) return false;
  return (
    runInProgress(run.status) ||
    run.status === "awaiting_reply" ||
    runNotSent(run.status) ||
    run.status === "unknown" ||
    ((run.status === "delivered" || run.status === "completed") && run.durationMs === null) ||
    run.taskOutcome === "blocked" ||
    run.reason === "approval_required"
  );
}

/** True when a one-time reminder actually ran and succeeded (safe to describe as "Reminded at ..."). */
export function wasOnceReminded(reminder: Pick<ReminderItem, "schedule" | "status" | "simulationHistory">): boolean {
  if (reminder.schedule?.kind !== "once" || reminder.status !== "completed") return false;
  const run = onceScheduledRun(reminder);
  if (!run) return false;
  return (run.status === "delivered" || run.status === "completed") && !isOnceUnconfirmedRun(run);
}

/**
 * Single shared pause/status classifier for scheduled tasks (including one-time reminders) and event automations
 * across the unified list and task modals (PRD ST4, ST7, E1, E13).
 */
export function resolveTaskPauseState(
  input: { kind: "reminder"; reminder: ReminderItem } | { kind: "event"; event: EventItem },
  now = new Date(),
): TaskPauseResolution {
  if (input.kind === "reminder") {
    const { reminder } = input;
    const isOnce = reminder.schedule?.kind === "once";
    const upcoming = isOnce ? onceIsUpcoming(reminder, now) : false;
    if (reminder.status === "paused") {
      const pausedFor = typeof reminder.pausedFor === "string" && reminder.pausedFor.length > 0 ? reminder.pausedFor : null;
      if (pausedFor !== null) {
        const systemPause: TaskSystemPauseKind =
          pausedFor === "delivery_failed"
            ? "delivery_failed"
            : pausedFor === "creator_left"
              ? "creator_left"
              : "auto_paused";
        const resumePermitted = systemPause === "creator_left" ? reminder.canManage && reminder.mine : reminder.canManage;
        return {
          inProgress: true,
          systemPause,
          waiting: {
            kind: systemPause,
            tone: reminder.canManage ? "warning" : "muted",
            detail: null,
            since: reminder.simulationHistory[0]?.runAt || reminder.createdAt || null,
          },
          // creator_left can only be resumed by the creator themselves; past one-time reminders cannot resume without a new time.
          canResume: (!isOnce || upcoming) && resumePermitted,
          canComplete: reminder.canManage,
          canReopen: false,
        };
      }
      return {
        inProgress: false,
        systemPause: null,
        waiting: null,
        canResume: false,
        canComplete: false,
        canReopen: reminder.canManage && (!isOnce || upcoming),
        reopenBlockedReason: isOnce && !upcoming ? "once_past" : null,
      };
    }
    if (reminder.status === "active") {
      const failed = latestRunProblem(reminder);
      return {
        inProgress: true,
        systemPause: null,
        waiting: failed
          ? {
              kind: isDeliveryFailureReason(failed.reason) ? "delivery" : "run_failed",
              tone: reminder.mine ? "warning" : "muted",
              detail: failed.reason ?? null,
              since: failed.runAt || reminder.createdAt || null,
              forOwner: reminder.mine ? null : reminder.createdBy?.name ?? null,
            }
          : null,
        canResume: false,
        canComplete: reminder.canManage,
        canReopen: false,
      };
    }
    if (reminder.status === "completed" && isOnce) {
      const run = onceScheduledRun(reminder);
      if (run && isOnceUnconfirmedRun(run)) {
        const running = runUnderway(run, now);
        return {
          inProgress: true,
          systemPause: null,
          waiting: running || run.status === "awaiting_continuation"
            ? null
            : {
                // Without a recorded failure the run may have worked, however long ago it started.
                kind: run.status === "awaiting_reply" || isDeliveryFailureReason(run.reason) ? "delivery"
                  : runNotSent(run.status) || run.reason || run.taskOutcome === "blocked" ? "run_failed" : "run_unconfirmed",
                tone: reminder.mine ? "warning" : "muted",
                detail: run.reason ?? null,
                since: run.runAt || reminder.createdAt || null,
                forOwner: reminder.mine ? null : reminder.createdBy?.name ?? null,
              },
          canResume: false,
          canComplete: reminder.canManage,
          sending: running,
          completeViaCancel: true,
          canReopen: false,
        };
      }
      return {
        inProgress: false,
        systemPause: null,
        waiting: null,
        canResume: false,
        canComplete: false,
        canReopen: false,
        reopenBlockedReason: "once_past",
      };
    }
    return {
      inProgress: false,
      systemPause: null,
      waiting: null,
      canResume: false,
      canComplete: false,
      canReopen: false,
      reopenBlockedReason: isOnce ? "once_past" : null,
    };
  }

  const { event } = input;
  const disconnected = isDisconnectedEventSource(event);
  // Losing the account itself pauses the automation and takes priority over repeated failures. While the account is
  // still attached, a pause came from a person or from repeated failures, even if the app has an access error.
  if (disconnected && (event.status === "active" || !event.source.connectionId)) {
    return {
      inProgress: true,
      systemPause: "reconnect",
      waiting: {
        kind: "reconnect",
        tone: event.mine ? "danger" : "muted",
        detail: event.source.name.split(" · ")[0] ?? event.source.name,
        since: event.lastRunAt ?? event.createdAt ?? null,
        forOwner: event.mine ? null : event.createdBy?.name ?? null,
      },
      canResume: false,
      canComplete: event.status === "active" && event.canManage,
      canReopen: false,
    };
  }
  const stopped = event.status !== "paused" ? null
    : event.pausedFor ?? ((event.consecutiveFailures ?? 0) >= 3 ? "event_failures" as const : null);
  if (stopped) {
    return {
      inProgress: true,
      systemPause: stopped,
      waiting: {
        kind: stopped,
        tone: event.canManage ? "warning" : "muted",
        detail: stopped === "event_failures" ? event.lastError ?? null : null,
        since: event.lastRunAt ?? event.createdAt ?? null,
      },
      canResume: event.canManage,
      canComplete: event.canManage,
      canReopen: false,
    };
  }
  if (event.status === "active") {
    return {
      inProgress: true,
      systemPause: null,
      waiting: isFailing(event)
        ? {
            kind: isDeliveryFailureReason(event.lastError) ? "delivery" : "run_failed",
            tone: event.mine ? "warning" : "muted",
            detail: event.lastError ?? null,
            since: event.lastRunAt ?? event.createdAt ?? null,
            forOwner: event.mine ? null : event.createdBy?.name ?? null,
          }
        : null,
      canResume: false,
      canComplete: event.canManage,
      canReopen: false,
    };
  }
  return {
    inProgress: false,
    systemPause: null,
    waiting: null,
    canResume: false,
    canComplete: false,
    canReopen: event.canManage,
  };
}

export type UnifiedGoalItem = {
  key: string;
  id: string;
  kind: UnifiedGoalKind;
  title: string;
  status: UnifiedGoalStatus;
  /** True for the member's own items (and orphaned goals awaiting admin takeover). */
  mine: boolean;
  takeOver: boolean;
  owner: { id: string; name: string };
  visibility: "personal" | "people" | "org";
  people: { memberId: string; name: string }[];
  waiting: WaitingHint | null;
  /** True when the viewer can resume a system-paused automation directly. */
  canResume?: boolean;
  /** True when the viewer is permitted to mark this active item complete via checkbox / menu. */
  canComplete: boolean;
  sending?: boolean;
  /** True when marking complete uses cancel (no Undo), e.g. clearing a failed past one-time reminder. */
  completeViaCancel?: boolean;
  /** True when the viewer is permitted to move this completed item back to active. */
  canReopen: boolean;
  /** Set when a completed one-time reminder cannot be reopened because its time has passed. */
  reopenBlockedReason?: "once_past" | null;
  /** Where the goal was initiated when started outside web chat (e.g. Slack #sales or Teams). */
  source?: GoalSummary["source"];
  /** Direct link back to the originating conversation (e.g. Slack thread), when available. */
  sourceUrl?: string | null;
  createdAt: string;
  endedAt: string | null;
  /** Plain-text searchable summary used by Team search. */
  searchText: string;
  goal?: GoalSummary;
  reminder?: ReminderItem;
  event?: EventItem;
};

export type UnifiedGoalLists = {
  mine: { active: UnifiedGoalItem[]; completed: UnifiedGoalItem[] };
  team: { active: UnifiedGoalItem[]; completed: UnifiedGoalItem[] };
};

function timestamp(iso: string | null | undefined, fallback: number): number {
  if (!iso) return fallback;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function isDisconnectedEventSource(event: EventItem): boolean {
  const problem = sourceState(event.source).problem;
  return problem === "eventAppDisconnected" || problem === "eventAppAccess";
}

function mapGoal(goal: GoalSummary, teamBalance: TeamBalanceState = "available"): UnifiedGoalItem | null {
  // Handover-replaced old goals do not appear separately; their history lives in the replacement goal.
  if (goal.replacedBy) return null;

  const isTakeOverLeft = goal.takeOver === "left";
  const isTakeOverReturned = goal.takeOver === "returned";
  const mine = goal.mine || isTakeOverLeft || isTakeOverReturned;
  const systemPaused =
    goal.pausedFor === "credits" ||
    goal.pausedFor === "access" ||
    isTakeOverLeft ||
    isTakeOverReturned;

  let status: UnifiedGoalStatus;
  if (goal.state === "done" || goal.state === "stopped") {
    status = "completed";
  } else if (goal.state === "paused") {
    // System-paused goals stay in progress with an explanation (ST4). Owner-paused/completed goals (pausedFor === "owner") move to Completed.
    status = systemPaused ? "active" : "completed";
  } else {
    status = "active";
  }

  let waiting: WaitingHint | null = null;
  if (status === "active") {
    // Check takeOver BEFORE pausedFor === "access", because the backend sets pausedFor: "access" when the owner left or returned.
    if (isTakeOverLeft) {
      waiting = {
        kind: "takeover",
        tone: "warning",
        detail: goal.owner.name,
        since: goal.waitingSince ?? goal.createdAt ?? null,
      };
    } else if (isTakeOverReturned) {
      waiting = {
        kind: "takeover_returned",
        tone: "warning",
        detail: null,
        since: goal.waitingSince ?? goal.createdAt ?? null,
      };
    } else if (goal.pausedFor === "access") {
      waiting = {
        kind: "access_lost",
        tone: mine ? "danger" : "muted",
        detail: null,
        since: goal.waitingSince ?? goal.createdAt ?? null,
        forOwner: mine ? null : goal.owner.name,
      };
    } else if (goal.state === "waiting") {
      waiting = {
        kind: goal.approval ? "approval" : "answer",
        tone: mine ? "warning" : "muted",
        detail: goal.waitingFor ?? null,
        since: goal.waitingSince ?? null,
        forOwner: mine ? null : goal.owner.name,
      };
    } else {
      const creditKind = resolveCreditsPauseKind(goal, teamBalance);
      if (creditKind) {
        waiting = {
          kind: creditKind,
          tone: mine ? "warning" : "muted",
          detail: null,
          since: goal.waitingSince ?? goal.createdAt ?? null,
          forOwner: mine ? null : goal.owner.name,
        };
      }
    }
  }

  const people = goal.people ?? [];
  const visibility: UnifiedGoalItem["visibility"] =
    goal.visibility === "org" ? "org" : people.length > 0 ? "people" : "personal";
  const createdAt = goal.createdAt ?? goal.endedAt ?? goal.nextCheckAt ?? "";
  const ownerId = goal.owner.userId || `name:${goal.owner.name}`;

  const sourceText = goal.source
    ? [goal.source.app, goal.source.channelName ? `#${goal.source.channelName}` : ""].filter(Boolean).join(" ")
    : "";

  return {
    key: `goal:${goal.id}`,
    id: goal.id,
    kind: "goal",
    title: goal.title,
    status,
    mine,
    takeOver: isTakeOverLeft,
    owner: { id: ownerId, name: goal.owner.name },
    visibility,
    people,
    waiting,
    // Backend PATCH /goals/{id} pause & reopen are owner-only (stopped goals cannot reopen).
    canComplete: goal.mine && status === "active" && !isTakeOverLeft,
    canReopen: goal.mine && status === "completed" && goal.state !== "stopped",
    source: goal.source,
    sourceUrl: goal.app === "slack" ? (goal.slackUrl ?? null) : null,
    createdAt,
    endedAt: goal.endedAt,
    searchText: [goal.title, goal.owner.name, plain(goal.progress ?? ""), plain(goal.waitingFor ?? ""), sourceText].join(" "),
    goal,
  };
}

export function taskSourceUrl(detail: unknown) {
  return detail && typeof detail === "object" && "sourceUrl" in detail && typeof detail.sourceUrl === "string"
    && detail.sourceUrl.startsWith("https://") ? detail.sourceUrl : null;
}

/** A discussion is private even when the task itself is visible to the team. */
export function taskDiscussion(reminder?: Pick<ReminderItem, "mine" | "channel" | "status" | "id">) {
  return reminder?.mine && reminder.channel === "web" && reminder.status !== "cancelled" ? "discuss-" + reminder.id : null;
}

function mapReminder(reminder: ReminderItem, now: Date): UnifiedGoalItem {
  const isOnce = reminder.schedule?.kind === "once";
  const taskState = resolveTaskPauseState({ kind: "reminder", reminder }, now);
  const status: UnifiedGoalStatus = taskState.inProgress ? "active" : "completed";
  const ownerName = reminder.createdBy?.name ?? "";
  const ownerId = reminder.createdBy?.id ?? (ownerName ? `name:${ownerName}` : "unknown");
  const scheduledRun = isOnce ? onceScheduledRun(reminder) : null;

  return {
    key: `${isOnce ? "once" : "schedule"}:${reminder.id}`,
    id: reminder.id,
    kind: isOnce ? "once" : "schedule",
    title: reminder.title,
    status,
    mine: reminder.mine,
    takeOver: false,
    owner: { id: ownerId, name: ownerName },
    visibility: reminder.visibility === "org" ? "org" : "personal",
    people: [],
    waiting: taskState.waiting,
    canResume: taskState.canResume,
    canComplete: taskState.canComplete,
    sending: taskState.sending,
    completeViaCancel: taskState.completeViaCancel,
    canReopen: taskState.canReopen,
    reopenBlockedReason: taskState.reopenBlockedReason ?? null,
    createdAt: reminder.createdAt,
    endedAt: !taskState.inProgress ? (scheduledRun?.runAt ?? null) : null,
    searchText: [reminder.title, ownerName, reminder.instruction].join(" "),
    reminder,
  };
}

function mapEvent(event: EventItem): UnifiedGoalItem {
  const taskState = resolveTaskPauseState({ kind: "event", event });
  const status: UnifiedGoalStatus = taskState.inProgress ? "active" : "completed";
  const ownerName = event.createdBy?.name ?? "";
  const ownerId = event.createdBy?.id ?? (ownerName ? `name:${ownerName}` : "unknown");

  return {
    key: `event:${event.id}`,
    id: event.id,
    kind: "event",
    title: event.title,
    status,
    mine: event.mine,
    takeOver: false,
    owner: { id: ownerId, name: ownerName },
    visibility: event.visibility === "org" ? "org" : "personal",
    people: [],
    waiting: taskState.waiting,
    canResume: taskState.canResume,
    canComplete: taskState.canComplete,
    canReopen: taskState.canReopen,
    createdAt: event.createdAt,
    endedAt: null,
    searchText: [event.title, ownerName, event.instruction, event.source.name].join(" "),
    event,
  };
}

/**
 * Active ordering (L4): waiting items first (longest waiting on top), then remaining items by creation time descending.
 */
function sortActiveUnifiedGoals(items: readonly UnifiedGoalItem[]): UnifiedGoalItem[] {
  return [...items].sort((a, b) => {
    const aWaiting = a.waiting !== null;
    const bWaiting = b.waiting !== null;
    if (aWaiting !== bWaiting) return aWaiting ? -1 : 1;
    if (aWaiting && bWaiting) {
      const diff = timestamp(a.waiting!.since, Number.MAX_SAFE_INTEGER) - timestamp(b.waiting!.since, Number.MAX_SAFE_INTEGER);
      if (diff !== 0) return diff;
    }
    const createdDiff = timestamp(b.createdAt, 0) - timestamp(a.createdAt, 0);
    if (createdDiff !== 0) return createdDiff;
    return a.key.localeCompare(b.key);
  });
}

/** Completed ordering: most recently completed or created first. */
function sortCompletedUnifiedGoals(items: readonly UnifiedGoalItem[]): UnifiedGoalItem[] {
  return [...items].sort((a, b) => {
    const diff = timestamp(b.endedAt ?? b.createdAt, 0) - timestamp(a.endedAt ?? a.createdAt, 0);
    if (diff !== 0) return diff;
    return a.key.localeCompare(b.key);
  });
}

/** Build the unified Mine and Team lists from existing goals, reminders (including one-time) and event automations. */
export function buildUnifiedGoals(input: {
  goals: readonly GoalSummary[];
  reminders: readonly ReminderItem[];
  events: readonly EventItem[];
  teamBalance?: TeamBalanceState;
  now?: Date;
  /** Newly started goal ID pinned to row 1 of `mine.active` (L8). */
  pinnedGoalId?: string | null;
}): UnifiedGoalLists {
  const seenGoals = new Set<string>();
  const all: UnifiedGoalItem[] = [];
  const balance: TeamBalanceState = input.teamBalance ?? "available";
  const now = input.now ?? new Date();

  for (const goal of input.goals) {
    if (seenGoals.has(goal.id)) continue;
    seenGoals.add(goal.id);
    const mapped = mapGoal(goal, balance);
    if (mapped) all.push(mapped);
  }
  for (const reminder of input.reminders) {
    all.push(mapReminder(reminder, now));
  }
  for (const event of input.events) {
    all.push(mapEvent(event));
  }

  const mineActive: UnifiedGoalItem[] = [];
  const mineCompleted: UnifiedGoalItem[] = [];
  const teamActive: UnifiedGoalItem[] = [];
  const teamCompleted: UnifiedGoalItem[] = [];

  for (const item of all) {
    if (item.mine) {
      if (item.status === "active") mineActive.push(item);
      else mineCompleted.push(item);
    } else {
      if (item.status === "active") teamActive.push(item);
      else teamCompleted.push(item);
    }
  }

  const sortedMineActive = sortActiveUnifiedGoals(mineActive);
  if (input.pinnedGoalId) {
    const pinnedIdx = sortedMineActive.findIndex((item) => item.kind === "goal" && item.id === input.pinnedGoalId);
    if (pinnedIdx > 0) {
      const [pinned] = sortedMineActive.splice(pinnedIdx, 1);
      sortedMineActive.unshift(pinned!);
    }
  }

  return {
    mine: {
      active: sortedMineActive,
      completed: sortCompletedUnifiedGoals(mineCompleted),
    },
    team: {
      active: sortActiveUnifiedGoals(teamActive),
      completed: sortCompletedUnifiedGoals(teamCompleted),
    },
  };
}

/** Distinct owners present on the Team tab, sorted by display name. */
export function teamOwners(items: readonly UnifiedGoalItem[]): { id: string; name: string }[] {
  const byId = new Map<string, string>();
  for (const item of items) {
    if (!item.owner.name) continue;
    if (!byId.has(item.owner.id)) byId.set(item.owner.id, item.owner.name);
  }
  return [...byId.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Filter Team items by free-text query (title, owner, progress) and multi-selected owners (T2). */
export function filterTeamGoals(
  items: readonly UnifiedGoalItem[],
  filter: { query: string; ownerIds: ReadonlySet<string> },
): UnifiedGoalItem[] {
  const q = filter.query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter.ownerIds.size > 0 && !filter.ownerIds.has(item.owner.id)) return false;
    if (!q) return true;
    return item.searchText.toLowerCase().includes(q);
  });
}

// ---- Goal deliverables extraction (D1, D8) ----

export type GoalDocLink = { docId: string; title: string; href: string };

const MD_DOC_LINK = /\[([^\]]+)\]\((?:https?:\/\/[^)\s]+)?(\/p\/([A-Za-z0-9_-]+)(?:[?#][^)\s]*)?)\)/g;
const RAW_DOC_LINK = /(?:^|[\s(])(\/p\/([A-Za-z0-9_-]+))/g;

/** Extract published Waka Doc links (`/p/{id}`) from a goal's result and activity log. */
export function extractGoalDocLinks(goal: Pick<GoalDetail, "result" | "log">): GoalDocLink[] {
  const found = new Map<string, GoalDocLink>();
  const texts = [goal.result ?? "", ...(goal.log ?? []).map((entry) => entry.text)];

  for (const text of texts) {
    if (!text.includes("/p/")) continue;
    for (const match of text.matchAll(MD_DOC_LINK)) {
      const [, rawTitle, href, docId] = match;
      if (docId && !found.has(docId)) {
        found.set(docId, { docId, title: plain(rawTitle ?? "") || docId, href: href! });
      }
    }
    for (const match of text.matchAll(RAW_DOC_LINK)) {
      const [, href, docId] = match;
      if (docId && !found.has(docId)) {
        found.set(docId, { docId, title: docId, href: href! });
      }
    }
  }

  return [...found.values()];
}

// ---- Goal modal activity grouping (D4) ----

type GoalActivityDayEntry = {
  key: string;
  text: string;
  waiting?: boolean;
  tone?: WaitingHint["tone"];
};

export type GoalActivityDayGroup = {
  dayKey: string;
  label: string;
  entries: GoalActivityDayEntry[];
};

/**
 * Group goal activity entries by calendar day in descending chronological order (newest day on top, D4).
 * When an active waiting item falls on a day, it is placed at the top of that day's entries without pulling
 * an older day above a newer day.
 */
export function groupGoalActivityByDay(input: {
  logs: readonly { at: string; text: string }[];
  waiting: { kind?: WaitingHint["kind"]; at: string; text: string; tone: WaitingHint["tone"] } | null;
  timeZone: string;
  locale: Locale;
}): GoalActivityDayGroup[] {
  const byDay = new Map<
    string,
    { label: string; waiting: GoalActivityDayEntry | null; logs: { atMs: number; index: number; entry: GoalActivityDayEntry }[] }
  >();

  const ensureDay = (iso: string) => {
    const dk = dayKey(iso, input.timeZone);
    let bucket = byDay.get(dk);
    if (!bucket) {
      bucket = { label: dateLabel(iso, input.timeZone, input.locale), waiting: null, logs: [] };
      byDay.set(dk, bucket);
    }
    return bucket;
  };

  // `team_credits_ready` is an interactive resume banner above; omit it from the read-only activity log below.
  if (input.waiting && input.waiting.kind !== "team_credits_ready") {
    const bucket = ensureDay(input.waiting.at);
    bucket.waiting = {
      key: "waiting-now",
      text: input.waiting.text,
      waiting: true,
      tone: input.waiting.tone,
    };
  }

  input.logs.forEach((entry, index) => {
    const bucket = ensureDay(entry.at);
    bucket.logs.push({
      atMs: timestamp(entry.at, 0),
      index,
      entry: { key: `${entry.at}-${index}`, text: plain(entry.text) },
    });
  });

  return [...byDay.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dk, bucket]) => {
      bucket.logs.sort((a, b) => (b.atMs !== a.atMs ? b.atMs - a.atMs : a.index - b.index));
      const entries = bucket.logs.map((item) => item.entry);
      if (bucket.waiting) entries.unshift(bucket.waiting);
      return { dayKey: dk, label: bucket.label, entries };
    });
}

// ---- Task modal routing state (?task={id}) ----

export type RecurringTaskModalState =
  | { kind: "event"; event: EventItem }
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "schedule" };

/**
 * Decide what RecurringTaskModal should render for `?task={id}` without flashing "Not found" while the event
 * triggers list is still loading or failed to load.
 */
export function resolveRecurringTaskModalState(input: {
  taskId: string;
  events: readonly EventItem[];
  eventsLoading: boolean;
  eventsError: unknown;
}): RecurringTaskModalState {
  const matchedEvent = input.events.find((event) => event.id === input.taskId);
  if (matchedEvent) return { kind: "event", event: matchedEvent };
  if (input.eventsLoading) return { kind: "loading" };
  if (input.eventsError) return { kind: "error" };
  return { kind: "schedule" };
}

export type CheckboxClickRecord = { at: number; x: number; y: number; section: "active" | "completed" } | null;

/**
 * Ignore pointer multi-clicks (`detail > 1`) and rapid follow-up clicks at the same screen spot within `windowMs`
 * so double-clicking a checkbox never toggles the next row that slides up under the cursor.
 * Keyboard activations (`detail === 0`) and normal sequential clicks (~1s apart) are never suppressed.
 */
export function evaluateCheckboxClick(
  last: CheckboxClickRecord,
  input: { detail: number; x: number; y: number; section: "active" | "completed"; now: number },
  windowMs = 500,
  radiusPx = 24,
): { ignore: boolean; next: CheckboxClickRecord } {
  if (input.detail === 0) return { ignore: false, next: last };
  if (input.detail > 1) return { ignore: true, next: last };
  if (
    last &&
    last.section === input.section &&
    input.now - last.at < windowMs &&
    Math.hypot(input.x - last.x, input.y - last.y) <= radiusPx
  ) {
    return { ignore: true, next: last };
  }
  return { ignore: false, next: { at: input.now, x: input.x, y: input.y, section: input.section } };
}

/** True once a task's run history has loaded and does not contain the `?run=` ID requested in the URL. */
export function isMissingSelectedRun(
  selectedRunId: string | null | undefined,
  runs: readonly { id: string }[] | null | undefined,
): boolean {
  if (!selectedRunId || !runs) return false;
  return !runs.some((run) => run.id === selectedRunId);
}

/**
 * Resolve `data-goal-row-key` candidates for restoring focus when closing a URL-driven modal.
 * Uses the explicitly clicked row key when available; after a page reload or direct URL open,
 * falls back to the currently open `?goal=` or `?task=` item's key (supporting both schedule and event tasks).
 */
export function resolveModalReturnRowKeys(input: {
  clickedKey: string | null;
  openGoalId: string | null;
  openTaskId: string | null;
  items: readonly Pick<UnifiedGoalItem, "key" | "id" | "kind">[];
}): string[] {
  if (input.clickedKey) return [input.clickedKey];
  if (input.openGoalId) return [`goal:${input.openGoalId}`];
  if (input.openTaskId) {
    const matched = input.items.find((item) => item.kind !== "goal" && item.id === input.openTaskId);
    return matched ? [matched.key] : [`schedule:${input.openTaskId}`, `once:${input.openTaskId}`, `event:${input.openTaskId}`];
  }
  return [];
}

/** How the last run of an event automation ended, worded in the task dialog. */
export const EVENT_RUN_LABELS = {
  completed: "remindersRunStatusCompleted",
  failed: "remindersRunStatusFailed",
  skipped: "eventNothingToSend",
} as const;

/**
 * Only web-initiated goals open in the right-side chat panel.
 * Goals initiated in Slack (`app === "slack"`) or Teams (`source.app === "teams"`) stay in their originating thread.
 */
export function isWebOriginatedGoal(
  goal: Pick<GoalSummary, "app" | "source"> | null | undefined,
): boolean {
  if (!goal) return false;
  return goal.app === "web" && !goal.source;
}

/**
 * Redirect legacy `/goals/new` and `/goals/new?talk={conversation}` links to `/goals?chat=new[&talk={conversation}]`
 * when `unified-goals` is enabled, preserving unrelated query params (org, attribution, locale) and hash.
 */
export function resolveNewGoalLegacyRedirect(
  search?: string | URLSearchParams | null,
  hash = "",
): string {
  const params = new URLSearchParams(search ? (typeof search === "string" ? search : search.toString()) : "");
  const suffix = hash && !hash.startsWith("#") ? `#${hash}` : hash;
  const talk = params.get("talk");
  params.delete("goal");
  params.delete("task");
  params.delete("run");
  params.delete("focus");
  params.set("chat", "new");
  if (talk && !isGoalConversation(talk)) {
    params.delete("talk");
  }
  return `/goals?${params.toString()}${suffix}`;
}

/**
 * Resolve where a legacy `/goals/{id}` URL redirects when `unified-goals` is enabled, preserving existing query
 * parameters (e.g. `?org=`, attribution/locale params) and hash:
 * - Handover-replaced goal -> replacement `/goals/{replacedBy}`
 * - Web-initiated goal -> `/goals?goal={id}&chat={id}` (plus `&focus=waiting` when waiting)
 * - Slack goal with a direct Slack link -> `/goals?goal={id}` (modal shows "Discuss in Slack" / "Open in Slack")
 * - Non-web goal without a direct external link (e.g. Teams, or Slack without permalink) -> `null` (stay on `/goals/{id}` so no existing capability becomes a dead end)
 */
export function resolveGoalLegacyRedirect(
  goal: Pick<GoalDetail, "id" | "app" | "source" | "state" | "replacedBy" | "slackUrl">,
  search?: string | URLSearchParams | null,
  hash = "",
): string | null {
  const params = new URLSearchParams(search ? (typeof search === "string" ? search : search.toString()) : "");
  const suffix = hash && !hash.startsWith("#") ? `#${hash}` : hash;
  if (goal.replacedBy && goal.replacedBy !== goal.id) {
    const query = params.toString();
    return `/goals/${encodeURIComponent(goal.replacedBy)}${query ? `?${query}` : ""}${suffix}`;
  }
  if (isWebOriginatedGoal(goal)) {
    params.set("goal", goal.id);
    params.set("chat", goal.id);
    if (!params.has("focus") && goal.state === "waiting") params.set("focus", "waiting");
    return `/goals?${params.toString()}${suffix}`;
  }
  if (goal.app === "slack" && Boolean(goal.slackUrl)) {
    params.set("goal", goal.id);
    params.delete("chat");
    params.delete("focus");
    return `/goals?${params.toString()}${suffix}`;
  }
  return null;
}

/**
 * Match a goal's `waitingFor` text against assistant messages within the current wait window.
 * Shared between the conversation renderer (to decide whether `waitingFor` was unsaid and needs a synthetic
 * assistant message) and waiting-message highlighting (to scroll to and highlight the exact prompt).
 */
export function matchWaitingAssistantMessage(input: {
  /** `plan` marks a plan card. Its steps can name the question, but it never asks it. */
  messages: readonly { id: string; role: string; text: string; at: number; plan?: boolean }[];
  waitingFor: string;
  waitingSince: string | null | undefined;
  locale: Locale;
}): { askedIn: number; unsaid: boolean; matchedId: string | null } {
  const asked = input.waitingFor;
  if (!asked) return { askedIn: -1, unsaid: false, matchedId: null };
  const waitingSinceMs = Date.parse(input.waitingSince ?? "");
  // A goal can ask the same again, so only what was said in this wait counts. The two are saved seconds apart, and
  // words the person wrote before the wait began answered whatever stands above them.
  const answeredAt = Math.max(0, ...input.messages.filter(({ role, at }) => role === "user" && at <= waitingSinceMs).map(({ at }) => at));
  const inWait = (msg?: { role: string; at: number; plan?: boolean }) =>
    Boolean(msg && msg.role === "assistant" && !msg.plan && msg.at >= answeredAt &&
      (Number.isNaN(waitingSinceMs) || msg.at >= waitingSinceMs - 60_000));
  const target = headline(asked, input.locale);
  let askedIn = -1;
  if (target) {
    for (let i = input.messages.length - 1; i >= 0; i -= 1) {
      const msg = input.messages[i]!;
      if (inWait(msg) && plain(msg.text).includes(target)) {
        askedIn = i;
        break;
      }
    }
  }
  // Waka seldom asks in the words it saved. Any question in its last message stands for them.
  let lastAssistant: (typeof input.messages)[number] | undefined;
  for (let i = input.messages.length - 1; i >= 0; i -= 1) {
    if (input.messages[i]!.role === "assistant") {
      lastAssistant = input.messages[i];
      break;
    }
  }
  const lastInWaitQuestion = inWait(lastAssistant) && /？|\?(?!\S*[\w=])/.test(plain(lastAssistant!.text));
  const unsaid = askedIn < 0 && !lastInWaitQuestion;
  const matchedId =
    askedIn >= 0
      ? input.messages[askedIn]!.id
      : lastInWaitQuestion
        ? lastAssistant!.id
        : inWait(lastAssistant)
          ? lastAssistant!.id
          : null;
  return { askedIn, unsaid, matchedId };
}

/**
 * Identify the exact message ID in a goal's conversation that corresponds to its current waiting prompt/question.
 * Used identically whether entering from the Goal Detail Modal, the list waiting hint, Activity, or a legacy link (E14).
 */
export function findWaitingMessageId(input: {
  messages: readonly { id: string; role: string; text: string; at: number; plan?: boolean }[];
  goal: Pick<GoalDetail, "state" | "waitingFor" | "waitingSince"> | null;
  openPromptIndex: number;
  locale: Locale;
}): string | null {
  if (!input.goal) return null;
  if (input.goal.state !== "waiting" && input.openPromptIndex < 0) return null;
  if (input.openPromptIndex >= 0) {
    return input.messages[input.openPromptIndex]?.id ?? null;
  }
  const matched = matchWaitingAssistantMessage({
    messages: input.messages,
    waitingFor: input.goal.waitingFor ?? "",
    waitingSince: input.goal.waitingSince,
    locale: input.locale,
  });
  if (matched.askedIn >= 0) return input.messages[matched.askedIn]!.id;
  for (let i = input.messages.length - 1; i >= 0; i -= 1) {
    if (input.messages[i]!.id === "goal") return "goal";
  }
  return matched.matchedId;
}

/**
 * Check whether any higher overlay (nested modal, sibling AlertDialog/Dialog in side chat, dropdown menu,
 * select, popover, sheet, or skill autocomplete listbox) is currently open besides `ownPopup`.
 * Pass `ignoreSideChatUnderlay: true` from the fullscreen side chat so a Goal Detail Modal sitting underneath
 * it does not block Esc inside the side chat, while true overlays above the side chat still close first.
 */
export function hasHigherOverlay(
  ownPopup: HTMLElement | null,
  options?: { ignoreSideChatUnderlay?: boolean },
): boolean {
  if (typeof document === "undefined") return false;
  const overlays = document.querySelectorAll(
    '[data-slot="dialog-content"][data-open], [data-slot="alert-dialog-content"][data-open], [data-slot="dropdown-menu-content"][data-open], [data-slot="select-content"][data-open], [data-slot="popover-content"][data-open], [data-slot="sheet-content"][data-open], #skill-suggestions',
  );
  for (const el of overlays) {
    if (ownPopup && (el === ownPopup || ownPopup.contains(el))) continue;
    if (options?.ignoreSideChatUnderlay && el.getAttribute("data-side-chat-underlay") === "true") continue;
    return true;
  }
  return false;
}
