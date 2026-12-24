"use client";

import { useWorkbenchOrg } from "@/components/workbench-state";
import type { Activity } from "@/lib/activity";
import { orgResources, useOrgResource, type OrgResource } from "@/lib/org-data";

/** What waits for the member. The menu count and the page share one answer, read again on focus and every minute while the tab shows. */
export function useActivity() {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(orgId ? orgResources.activity(orgId) as OrgResource<unknown> as OrgResource<Activity> : null, { revalidateOnFocus: true, refreshInterval: 60_000 });
}
