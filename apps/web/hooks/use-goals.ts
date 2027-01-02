"use client";

import { goalEnded } from "@/components/goal-parts";
import { useWorkbenchOrg } from "@/components/workbench-state";
import type { GoalDetail, GoalSummary, TeamGoals } from "@/lib/goals";
import { orgResources, useOrgResource, type OrgResource } from "@/lib/org-data";

export type GoalList = { goals: GoalSummary[]; slackUrl: string | null; webGoals: boolean };

/** The member's goals and the team's. The menu count and the page share one answer, read again on focus and every minute while the tab shows. */
export function useGoals(on = true) {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(on && orgId ? orgResources.goals(orgId) as OrgResource<unknown> as OrgResource<GoalList> : null, { revalidateOnFocus: true, refreshInterval: 60_000 });
}

/** The reply stream covers only the current send. Follow background checks while the goal is on screen. */
export function goalRefreshInterval(goal: GoalDetail | undefined) {
  if (goal?.pendingShare && !goal.pendingShare.failed) return 1000;
  if (goal && goalEnded(goal)) return 0;
  // A Slack read can ask Slack to verify access.
  return goal?.app === "slack" || goal?.state === "paused" ? 30_000 : 5_000;
}

/** A legacy reader can lose the displayed history even when the goal has ended. Only watch the detail, not the entire chat. */
export const WATCH_SHARED_GOAL = {
  revalidateOnFocus: true,
  dedupingInterval: 500,
  refreshInterval: (data?: Record<string, unknown>) => {
    const goal = data?.goal as GoalDetail | undefined;
    return goal?.app === "web" && !goal.mine && !goal.protectedHistory ? 1000 : goalRefreshInterval(goal);
  },
};

export const WATCH_GOAL = {
  revalidateOnFocus: true,
  refreshInterval: (data?: Record<string, unknown>) => goalRefreshInterval(data?.goal as GoalDetail | undefined),
};

/** Each read asks Slack about every channel with a goal, so an open page reads these less often. */
const FROM_SLACK = { revalidateOnFocus: true, refreshInterval: 5 * 60_000 };

export type OwnGoalSource = { app: "slack"; channelName?: string; slackUrl: string | null };

export function useChannelGoals(on: boolean) {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(
    on && orgId
      ? orgResources.channelGoals(orgId) as OrgResource<unknown> as OrgResource<{
          goals: GoalSummary[];
          ownSources?: Record<string, OwnGoalSource>;
        }>
      : null,
    FROM_SLACK,
  );
}

export function useTeamGoals() {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(orgId ? orgResources.teamGoals(orgId) as OrgResource<unknown> as OrgResource<TeamGoals> : null, FROM_SLACK);
}

/** How many goals wait for this member. */
export const goalsWaiting = (list: GoalList | undefined) => list?.goals.filter((goal) => goal.mine && goal.state === "waiting").length ?? 0;
