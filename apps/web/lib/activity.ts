import type { RunStatus, ScheduledTaskOutcome } from "@waka/db";

/** Set in the browser while its last page load showed Activity in the menu. Names no person or team. */
export const ACTIVITY_NAV_COOKIE = "waka_activity";

export type ActivityChannel = "web" | "slack" | "teams" | "telegram" | "whatsapp" | "imessage";

/** An approval card that waits for the member. `url` opens the card, its chat, or nothing when neither link is known. */
export type ActivityApproval = {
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
