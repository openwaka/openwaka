"use client";

import { useWorkbenchOrg } from "@/components/workbench-state";
import type { GoalSummary, TeamGoals } from "@/lib/goals";
import { orgResources, useOrgResource, type OrgResource } from "@/lib/org-data";

export type GoalList = { goals: GoalSummary[]; slackUrl: string | null; webGoals: boolean };

/** The member's goals and the team's. The menu count and the page share one answer, read again on focus and every minute while the tab shows. */
export function useGoals(on = true) {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(on && orgId ? orgResources.goals(orgId) as OrgResource<unknown> as OrgResource<GoalList> : null, { revalidateOnFocus: true, refreshInterval: 60_000 });
}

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
