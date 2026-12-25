import type { RunStatus, ScheduledTaskOutcome } from "@waka/db";

/** Set in the browser while its last page load showed Activity in the menu. Names no person or team. */
export const ACTIVITY_NAV_COOKIE = "waka_activity";

/** Every source, in the order of the page's filters. */
export const ACTIVITY_SOURCES = ["slack", "teams", "whatsapp", "telegram", "imessage", "web", "goal", "task"] as const;
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

export type ActivityOutcome = "approved" | "denied" | "answered" | "expired" | "withdrawn" | "dismissed" | "done";

/** Something that waits for the member, or that once did. It keeps its `id` when it is handled. */
export type ActivityItem = {
  id: string;
  kind: "approval" | "question" | "run";
  source: ActivitySource;
  /** The first line of the approval card, the goal's title or the automation's title. */
  title: string;
  /** When it began to wait. In the history: when it was handled, which is what the history is sorted by. */
  at: string | null;
  unread: boolean;
  /** Where it is handled: a link out of Waka, or a path in the console. Without either, the row opens nothing. */
  url: string | null;
  href: string | null;
  /** The channel's name without "#". Null when the chat app did not name it. */
  room: string | null;
  /** It is about a private chat with Waka. */
  direct: boolean;
  /** What the goal asked. */
  question: string | null;
  /** `sentTo` is the name of the channel the result went to, without "#". Null with `direct` means a private chat. */
  run: { status: RunStatus; taskOutcome: ScheduledTaskOutcome | null; reason: string | null; sentTo: string | null } | null;
  /** Null while it waits. */
  outcome: ActivityOutcome | null;
};

/** `sources`: where the member has or had items. Slack and Teams are a filter only while `connected`. */
export type ActivityFeed = { waiting: ActivityItem[]; connected: ("slack" | "teams")[]; sources: ActivitySource[] };

/** Handled items, newest first. `next` is the `before` of the following page. */
export type ActivityPage = { items: ActivityItem[]; next: string | null };

export type ActivityChange = "seen" | "dismiss" | "remove" | "undo";

// What the API answers until it sends ActivityFeed. The page no longer reads these.

export type ActivityChannel = "web" | "slack" | "teams" | "telegram" | "whatsapp" | "imessage";

/** An approval card that waits for the member. `url` opens the card, its chat, or nothing when neither link is known. */
type ActivityApproval = {
  id: string; title: string; channel: ActivityChannel; at: string; url: string | null;
  /** The card is about a private chat with Waka. */
  direct: boolean;
  /** Null when the chat app did not name the channel. */
  room: string | null;
};

export type ActivityGoal = { app?: "web"; id: string; title: string; question: string; direct: boolean; room: string | null };

/** The latest run of the member's own task, when it needs a look. `id` is the run. */
export type ActivityRun = {
  id: string; taskId: string; title: string; at: string;
  status: RunStatus; taskOutcome: ScheduledTaskOutcome | null; reason: string | null;
};

export type Activity = { approvals: ActivityApproval[]; goals: ActivityGoal[]; runs: ActivityRun[] };

export function activityCount(activity: Activity | undefined) {
  return activity ? activity.approvals.length + activity.goals.length + activity.runs.length : 0;
}
