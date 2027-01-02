import { withOrg } from "./org-link";

/** Set in the browser while its last page load showed Goals in the menu. Names no person or team. */
export const GOALS_NAV_COOKIE = "waka_goals";

/** Set in the browser while its last page load had the unified Goals experience on. Names no person or team. */
export const UNIFIED_GOALS_NAV_COOKIE = "waka_unified_goals";

/** The page of a goal for a link outside the console. */
export const goalLinkPath = (organizationId: string, id: string) => withOrg(`/goals/${id}`, organizationId);

export type GoalState = "active" | "waiting" | "paused" | "done" | "stopped";

export type GoalOrigin = {
  app: "slack" | "teams";
  channelName?: string | null;
};

export type GoalSummary = {
  id: string;
  app: "web" | "slack";
  mine: boolean;
  access: "owner" | "participant" | "team";
  /** The owner left the team, so this admin may take the goal over. */
  takeOver?: "left" | "returned";
  protectedHistory?: true;
  people?: { memberId: string; name: string }[];
  owner: { name: string; userId?: string | null };
  visibility: "personal" | "org";
  waitingSince: string | null;
  /** What the goal waits for: a question, or the first line of a card that asks for approval. Left out for whoever sees only the overview of a goal in Slack. */
  waitingFor?: string | null;
  /** The goal waits on a card, not a question. */
  approval?: true;
  steps: { done: number; total: number };
  title: string;
  state: GoalState;
  createdAt: string;
  pausedFor: "owner" | "credits" | "access" | null;
  /** True when the goal's own credit cap has been reached (distinguishes own-cap pause from team-credits pause). */
  capped?: true;
  /** Only when the reader may open the successor of a handed-over goal. */
  replacedBy?: string;
  progress: string | null;
  nextCheckAt: string | null;
  /** When a done or stopped goal ended. */
  endedAt: string | null;
  /** Origin app and verified channel name when unified-goals is enabled. Never includes private channels the viewer cannot open. */
  source?: GoalOrigin;
  /** For a Slack goal in unified list views when unified-goals is enabled: direct thread link or Slack fallback. */
  slackUrl?: string | null;
};

/** Credits are left out while billing is off. */
export type TeamGoal = GoalSummary & { creditsUsed?: number };
/** One person's unfinished goals whose titles the admin may not see. They are only counted. */
export type PrivateGoals = { name: string; open: number; waitingLong: number; creditsUsed?: number };
export type TeamGoals = { goals: TeamGoal[]; private: PrivateGoals[] };

const DAY = 24 * 60 * 60_000;
/** Whether it has waited for more than a day. */
export const waitsLong = ({ state, waitingSince }: Pick<GoalSummary, "state" | "waitingSince">, now = Date.now()) =>
  state === "waiting" && !!waitingSince && now - Date.parse(waitingSince) > DAY;

/** What continues the goal before its next check: a reply in one email or Slack thread, a new Slack message, or another event from `name`. */
export type GoalWatch = { on: "email" | "reply" | "message" | "event"; name: string };

export type GoalSharePreview = { revision: string; messages: number; fileCount: number; filenames: string[] };

export type GoalDetail = GoalSummary & {
  pendingShare?: import("@waka/db").ShareAttempt;
  shareId?: string;
  partialHistory?: true;
  historyLost?: true;
  /** For a web goal. The owner's is a short ID, everyone else's the full address. */
  conversation?: string;
  deliveries?: { filename: string; url: string }[];
  doneWhen?: string;
  plan: { step: string; done: boolean }[];
  /** Newest first. */
  log?: { at: string; text: string }[];
  result: string | null;
  watches?: GoalWatch[];
  /** The goal this one was taken over from. Only for someone who can open that conversation now. */
  earlier?: string;
  /** Who the owner offered the goal to. Only those two get it. */
  offer?: { name: string };
  /** For a goal in Slack: its thread, or Waka in Slack when the thread's link is unavailable. Null without Slack. */
  slackUrl?: string | null;
  /** Whole credits. Left out while billing is off: no cap applies then. */
  credits?: {
    used: number; cap: number;
    /** About how many more checks fit below the cap, while the goal still has any. */
    checksLeft?: number;
    /** What the reader's own talk with Waka in a web goal cost outside the cap. Left out for a goal from before this was recorded. */
    talk?: number;
  };
};
