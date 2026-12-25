"use client";

import { useWorkbenchOrg } from "@/components/workbench-state";
import type { GoalSummary } from "@/lib/goals";
import { orgResources, useOrgResource, type OrgResource } from "@/lib/org-data";

export type GoalList = { goals: GoalSummary[]; slackUrl: string | null; webGoals: boolean };

/** The member's goals and the team's. The menu count and the page share one answer, read again on focus and every minute while the tab shows. */
export function useGoals(on = true) {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(on && orgId ? orgResources.goals(orgId) as OrgResource<unknown> as OrgResource<GoalList> : null, { revalidateOnFocus: true, refreshInterval: 60_000 });
}

/** How many goals wait for this member. */
export const goalsWaiting = (list: GoalList | undefined) => list?.goals.filter((goal) => goal.mine && goal.state === "waiting").length ?? 0;
