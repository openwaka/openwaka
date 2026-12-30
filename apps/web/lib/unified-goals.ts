import { reasonParts } from "@/lib/channel-view";
import { sourceState, type EventItem } from "@/lib/event-view-model";
import { dateLabel, dayKey, plain } from "@/lib/goal-days";
import type { GoalDetail, GoalSummary } from "@/lib/goals";
import type { Locale } from "@/lib/locale";
import { failingRun, isChannelProblem, isFailing } from "@/lib/reminder-view-model";
import type { ReminderItem } from "@/lib/state";

type UnifiedGoalKind = "goal" | "schedule" | "event";
export type UnifiedGoalStatus = "active" | "completed";

type WaitingReasonKind =
  | "answer"
  | "approval"
  | "credits"
  | "team_credits"
  | "team_credits_ready"
  | "delivery"
  | "run_failed"
  | "event_failures"
  | "delivery_failed"
  | "creator_left"
  | "auto_paused"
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
  /** True when the task belongs in "In progress" / Overview "Running". */
  inProgress: boolean;
  /** Non-null when paused automatically by the system (never treated as user-completed). */
  systemPause: TaskSystemPauseKind | null;
  waiting: WaitingHint | null;
  canResume: boolean;
  canComplete: boolean;
  canReopen: boolean;
};

/**
 * Single shared pause/status classifier for scheduled tasks (including one-time reminders) and event automations
 * across the unified list, task modals, and Automations Overview (PRD ST4).
 */
export function resolveTaskPauseState(
  input: { kind: "reminder"; reminder: ReminderItem } | { kind: "event"; event: EventItem },
): TaskPauseResolution {
  if (input.kind === "reminder") {
    const { reminder } = input;
    const isOnce = reminder.schedule?.kind === "once";
    if (reminder.status === "paused") {
      const pausedFor = typeof reminder.pausedFor === "string" && reminder.pausedFor.length > 0 ? reminder.pausedFor : null;
      if (pausedFor !== null) {
        const systemPause: TaskSystemPauseKind =
          pausedFor === "delivery_failed"
            ? "delivery_failed"
            : pausedFor === "creator_left"
              ? "creator_left"
              : "auto_paused";
        return {
          inProgress: true,
          systemPause,
          waiting: {
            kind: systemPause,
            tone: reminder.canManage ? "warning" : "muted",
            detail: null,
            since: reminder.simulationHistory[0]?.runAt || reminder.createdAt || null,
          },
          // creator_left can only be resumed by the creator themselves; others would immediately be paused again.
          canResume: systemPause === "creator_left" ? reminder.canManage && reminder.mine : reminder.canManage,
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
        canReopen: !isOnce && reminder.canManage,
      };
    }
    if (reminder.status === "active") {
      const failed = failingRun(reminder);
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
        canComplete: !isOnce && reminder.canManage,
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
  /** True when the viewer is permitted to move this completed item back to active. */
  canReopen: boolean;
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
        kind: "reconnect",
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
    createdAt,
    endedAt: goal.endedAt,
    searchText: [goal.title, goal.owner.name, plain(goal.progress ?? ""), plain(goal.waitingFor ?? "")].join(" "),
    goal,
  };
}

function mapReminder(reminder: ReminderItem): UnifiedGoalItem | null {
  // One-time reminders never enter the Goals list; they stay in the Automations overview (A3, E1).
  if (reminder.schedule?.kind === "once") return null;

  const taskState = resolveTaskPauseState({ kind: "reminder", reminder });
  const status: UnifiedGoalStatus = taskState.inProgress ? "active" : "completed";
  const ownerName = reminder.createdBy?.name ?? "";
  const ownerId = reminder.createdBy?.id ?? (ownerName ? `name:${ownerName}` : "unknown");

  return {
    key: `schedule:${reminder.id}`,
    id: reminder.id,
    kind: "schedule",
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
    canReopen: taskState.canReopen,
    createdAt: reminder.createdAt,
    endedAt: null,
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

/** Build the unified Mine and Team lists from existing goals, reminders and event automations. */
export function buildUnifiedGoals(input: {
  goals: readonly GoalSummary[];
  reminders: readonly ReminderItem[];
  events: readonly EventItem[];
  teamBalance?: TeamBalanceState;
}): UnifiedGoalLists {
  const seenGoals = new Set<string>();
  const all: UnifiedGoalItem[] = [];
  const balance: TeamBalanceState = input.teamBalance ?? "available";

  for (const goal of input.goals) {
    if (seenGoals.has(goal.id)) continue;
    seenGoals.add(goal.id);
    const mapped = mapGoal(goal, balance);
    if (mapped) all.push(mapped);
  }
  for (const reminder of input.reminders) {
    const mapped = mapReminder(reminder);
    if (mapped) all.push(mapped);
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

  return {
    mine: {
      active: sortActiveUnifiedGoals(mineActive),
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

// ---- Automations Overview (O1–O4) ----

type OverviewRowKind = "schedule" | "event" | "once" | "goal-check";

export type OverviewRow = {
  key: string;
  id: string;
  kind: OverviewRowKind;
  title: string;
  /** Belonging goal title, or null for one-time reminders. */
  goalTitle: string | null;
  /** Set when this row belongs to a multi-step finite goal (O2). */
  goalId: string | null;
  running: boolean;
  hasProblem: boolean;
  stoppedReason: "paused" | "goal_completed" | "ended" | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
  reminder?: ReminderItem;
  event?: EventItem;
  goal?: GoalSummary;
};

/**
 * Build the Automations Overview lists (O1–O4):
 * - Running: problem rows first, then normal recurring/goal tasks, then upcoming one-time reminders last.
 * - Not running: paused automations and tasks of completed goals (finished one-time reminders are omitted per PRD).
 */
export function buildAutomationsOverview(input: {
  goals: readonly GoalSummary[];
  reminders: readonly ReminderItem[];
  events: readonly EventItem[];
}): { running: OverviewRow[]; stopped: OverviewRow[] } {
  const running: OverviewRow[] = [];
  const stopped: OverviewRow[] = [];

  for (const reminder of input.reminders) {
    const isOnce = reminder.schedule?.kind === "once";
    const taskState = resolveTaskPauseState({ kind: "reminder", reminder });
    if (isOnce && !taskState.inProgress) {
      // Finished, cancelled, or user-paused one-time reminders stay hidden from the overview; old links still open their runs.
      continue;
    }
    const lastRun = reminder.simulationHistory[0];
    const row: OverviewRow = {
      key: `${isOnce ? "once" : "schedule"}:${reminder.id}`,
      id: reminder.id,
      kind: isOnce ? "once" : "schedule",
      title: reminder.title,
      goalTitle: isOnce ? null : reminder.title,
      goalId: null,
      running: taskState.inProgress,
      hasProblem: Boolean(taskState.systemPause || failingRun(reminder)),
      stoppedReason: taskState.inProgress ? null : reminder.status === "paused" ? "paused" : "ended",
      lastRunAt: lastRun?.runAt ?? null,
      nextRunAt: reminder.nextRunAt,
      createdAt: reminder.createdAt,
      reminder,
    };
    if (row.running) running.push(row);
    else stopped.push(row);
  }

  for (const event of input.events) {
    const taskState = resolveTaskPauseState({ kind: "event", event });
    const row: OverviewRow = {
      key: `event:${event.id}`,
      id: event.id,
      kind: "event",
      title: event.title,
      goalTitle: event.title,
      goalId: null,
      running: taskState.inProgress,
      hasProblem: Boolean(taskState.systemPause || isFailing(event)),
      stoppedReason: taskState.inProgress ? null : "paused",
      lastRunAt: event.lastRunAt,
      nextRunAt: null,
      createdAt: event.createdAt,
      event,
    };
    if (row.running) running.push(row);
    else stopped.push(row);
  }

  const seenGoals = new Set<string>();
  for (const goal of input.goals) {
    if ((!goal.mine && !goal.takeOver) || goal.replacedBy || seenGoals.has(goal.id)) continue;
    seenGoals.add(goal.id);
    const systemPaused =
      goal.state === "paused" &&
      (goal.pausedFor === "access" ||
        goal.pausedFor === "credits" ||
        goal.takeOver === "left" ||
        goal.takeOver === "returned");
    // System-paused goals have nextCheckAt cleared by pauseGoal, yet still belong at the top of Running with their error reason.
    const isRunning = systemPaused || (Boolean(goal.nextCheckAt) && (goal.state === "active" || goal.state === "waiting"));
    const isStopped = !isRunning && (goal.state === "done" || goal.state === "stopped" || (goal.state === "paused" && !systemPaused));
    if (!isRunning && !isStopped) continue;
    const row: OverviewRow = {
      key: `goal-check:${goal.id}`,
      id: goal.id,
      kind: "goal-check",
      title: goal.title,
      goalTitle: goal.title,
      goalId: goal.id,
      running: isRunning,
      hasProblem: systemPaused,
      // Owner-completed goals (state: paused, pausedFor: owner) match the Completed list and show "Goal finished" in overview.
      stoppedReason: isRunning ? null : "goal_completed",
      lastRunAt: goal.endedAt,
      nextRunAt: goal.nextCheckAt,
      createdAt: goal.createdAt ?? goal.endedAt ?? goal.nextCheckAt ?? "",
      goal,
    };
    if (row.running) running.push(row);
    else stopped.push(row);
  }

  running.sort((a, b) => {
    // One-time reminders always sit last (O3).
    const aOnce = a.kind === "once";
    const bOnce = b.kind === "once";
    if (aOnce !== bOnce) return aOnce ? 1 : -1;
    // Problem rows first (O1).
    if (a.hasProblem !== b.hasProblem) return a.hasProblem ? -1 : 1;
    if (aOnce && bOnce) {
      return timestamp(a.nextRunAt, Number.MAX_SAFE_INTEGER) - timestamp(b.nextRunAt, Number.MAX_SAFE_INTEGER);
    }
    const createdDiff = timestamp(b.createdAt, 0) - timestamp(a.createdAt, 0);
    if (createdDiff !== 0) return createdDiff;
    return a.key.localeCompare(b.key);
  });

  stopped.sort((a, b) => {
    const diff = timestamp(b.lastRunAt ?? b.createdAt, 0) - timestamp(a.lastRunAt ?? a.createdAt, 0);
    if (diff !== 0) return diff;
    return a.key.localeCompare(b.key);
  });

  return { running, stopped };
}

export function filterOverviewRows(rows: readonly OverviewRow[], query: string): OverviewRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((row) =>
    [
      row.title,
      row.goalTitle ?? "",
      row.reminder?.instruction ?? "",
      row.event?.instruction ?? "",
      row.event?.source.name ?? "",
      row.event?.lastError ?? "",
      row.goal?.progress ?? "",
    ].some((text) => text.toLowerCase().includes(q)),
  );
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
    return matched ? [matched.key] : [`schedule:${input.openTaskId}`, `event:${input.openTaskId}`];
  }
  return [];
}

/** How the last run of an event automation ended, worded the same in the task dialog and the overview. */
export const EVENT_RUN_LABELS = {
  completed: "remindersRunStatusCompleted",
  failed: "remindersRunStatusFailed",
  skipped: "eventNothingToSend",
} as const;

/** Last result of an event automation in the overview. Resuming clears `lastError`, so a run without one can still have failed. */
export function overviewEventResult({ lastRun }: Pick<EventItem, "lastRun">) {
  const status = lastRun?.status ?? "completed", isError = status === "failed";
  return { output: isError ? null : lastRun?.output ?? null, key: EVENT_RUN_LABELS[status], isError };
}

/** Fallback status label for a goal row in the Automations overview when `goal.progress` is empty. */
export function overviewGoalFallbackResultKey(
  goal: Pick<GoalSummary, "state" | "pausedFor" | "takeOver">,
): "goalsDone" | "goalsStopped" | "goalsPaused" | "unifiedGoalsInProgress" {
  if (goal.state === "done") return "goalsDone";
  if (goal.state === "stopped") return "goalsStopped";
  if (goal.state === "paused") {
    const systemPaused =
      goal.pausedFor === "access" ||
      goal.pausedFor === "credits" ||
      goal.takeOver === "left" ||
      goal.takeOver === "returned";
    return systemPaused ? "goalsPaused" : "goalsDone";
  }
  return "unifiedGoalsInProgress";
}
