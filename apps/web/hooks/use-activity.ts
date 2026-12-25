"use client";

import useSWRInfinite from "swr/infinite";

import { useWorkbenchOrg } from "@/components/workbench-state";
import type { ActivityFeed, ActivityPage, ActivitySource } from "@/lib/activity";
import type { ActivityState } from "@/lib/activity-feed";
import { orgResources, useOrgResource, type OrgResource } from "@/lib/org-data";

const LIVE = { revalidateOnFocus: true, refreshInterval: 60_000 };

/** What waits for the member. The menu count and the page share one answer, read again on focus and every minute while the tab shows. */
export function useActivity() {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(orgId ? orgResources.activity(orgId) as OrgResource<unknown> as OrgResource<ActivityFeed> : null, LIVE);
}

export type HistoryStatus = "loading" | "error" | "more" | "end";

/** The handled items of one source, or of all. A refresh reads the first page again, and the later ones only if it changed. */
export function useActivityHistory(source: ActivitySource | null) {
  const { orgId } = useWorkbenchOrg();
  const { data, error, size, setSize, isValidating, mutate } = useSWRInfinite<ActivityPage, Error>(
    (_index: number, previous: ActivityPage | null) => !orgId || (previous && !previous.next) ? null : ["activity-history", orgId, source, previous?.next ?? null],
    ([, org, only, before]: [string, string, ActivitySource | null, string | null]) => orgResources.activityHistory(org, only, before).load() as Promise<unknown> as Promise<ActivityPage>,
    LIVE,
  );
  const more = Boolean(data?.at(-1)?.next), missing = !data || (more && data.length < size);
  const status: HistoryStatus = missing ? error && !isValidating ? "error" : "loading" : more ? "more" : "end";
  return {
    pages: data, error, status,
    loadMore: () => void setSize(size + 1),
    retry: () => void setSize(size),
    update: (next: (state: ActivityState) => ActivityState) => mutate((pages) => next({ pages }).pages?.map((page) => ({
      ...page, items: source ? page.items.filter((item) => item.source === source) : page.items,
    })), { revalidate: false }),
  };
}
