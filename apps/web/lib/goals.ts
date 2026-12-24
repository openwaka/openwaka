/** Set in the browser while its last page load showed Goals in the menu. Names no person or team. */
export const GOALS_NAV_COOKIE = "waka_goals";

export type GoalState = "active" | "waiting" | "paused" | "done" | "stopped";

export type GoalSummary = {
  id: string;
  app: "web" | "slack";
  mine: boolean;
  access: "owner" | "participant" | "team";
  people?: { memberId: string; name: string }[];
  owner: { name: string };
  visibility: "personal" | "org";
  waitingSince: string | null;
  /** What the goal waits for: a question, or the first line of a card that asks for approval. Left out for members who only see the overview. */
  waitingFor?: string | null;
  /** The goal waits on a card, not a question. */
  approval?: true;
  steps: { done: number; total: number };
  title: string;
  state: GoalState;
  progress: string | null;
  nextCheckAt: string | null;
  /** When a done or stopped goal ended. */
  endedAt: string | null;
  direct?: boolean;
  /** Null when Slack did not name the channel. */
  channelName?: string | null;
};

/** What continues the goal before its next check: a reply in one email or Slack thread, a new Slack message, or another event from `name`. */
export type GoalWatch = { on: "email" | "reply" | "message" | "event"; name: string };

export type GoalDetail = GoalSummary & {
  /** Only the owner and participants get this and the other private details. The owner's is a short ID, a participant's the full address. */
  conversation?: string;
  doneWhen?: string;
  plan: { step: string; done: boolean }[];
  /** Newest first. */
  log?: { at: string; text: string }[];
  result: string | null;
  watches?: GoalWatch[];
  /** The goal's thread, or Waka in Slack when the thread's link is unavailable. Null without Slack. */
  slackUrl?: string | null;
  /** Whole credits. Left out while billing is off: no cap applies then. */
  credits?: { used: number; cap: number };
};
