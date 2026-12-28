"use client";

import * as React from "react";
import { useSWRConfig } from "swr";
import useSWRInfinite, { unstable_serialize } from "swr/infinite";

import { useWorkbenchOrg } from "@/components/workbench-state";
import { ACTIVITY_SOURCES, type ActivityFeed, type ActivityPage, type ActivityRequests, type ActivitySource } from "@/lib/activity";
import type { ActivityState } from "@/lib/activity-feed";
import { orgResources, useOrgResource, type OrgResource } from "@/lib/org-data";

const LIVE = { revalidateOnFocus: true, refreshInterval: 60_000 };

/** What waits for the member. The menu count and the page share one answer, read again on focus and every minute while the tab shows. */
export function useActivity() {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(orgId ? orgResources.activity(orgId) as OrgResource<unknown> as OrgResource<ActivityFeed> : null, LIVE);
}

/** Incoming and outgoing team requests for the Requests tab on the Activity page. */
export function useActivityRequests(enabled = true) {
  const { orgId } = useWorkbenchOrg();
  return useOrgResource(enabled && orgId ? orgResources.activityRequests(orgId) as OrgResource<unknown> as OrgResource<ActivityRequests> : null, LIVE);
}

const HISTORY = "activity-history";
type HistoryKey = [typeof HISTORY, string, ActivitySource | null, string | null];
const historyKey = (orgId: string | null, source: ActivitySource | null) => (_index: number, previous: ActivityPage | null): HistoryKey | null =>
  !orgId || (previous && !previous.next) ? null : [HISTORY, orgId, source, previous?.next ?? null];

export type HistoryStatus = "loading" | "error" | "more" | "end";

/** The handled items of one source, or of all. A refresh reads the first page again, and the later ones only if it changed. */
export function useActivityHistory(source: ActivitySource | null, enabled = true) {
  const { orgId } = useWorkbenchOrg();
  const { mutate } = useSWRConfig();
  const activeOrg = enabled ? orgId : null;
  const { data, error, size, setSize, isValidating } = useSWRInfinite<ActivityPage, Error>(
    historyKey(activeOrg, source),
    ([, org, only, before]: HistoryKey) => orgResources.activityHistory(org, only, before).load() as Promise<unknown> as Promise<ActivityPage>,
    LIVE,
  );
  const more = Boolean(data?.at(-1)?.next), missing = !data || (more && data.length < size);
  const status: HistoryStatus = !enabled ? "end" : missing ? error && !isValidating ? "error" : "loading" : more ? "more" : "end";
  // A change to the list drops the answer that was on its way, and the error of one that failed. Either is asked for again.
  const dropped = Boolean(activeOrg) && missing && !error && !isValidating;
  React.useEffect(() => {
    if (dropped) void setSize(size);
  }, [dropped, setSize, size]);
  return {
    pages: data, error, status,
    loadMore: () => void setSize(size + 1),
    retry: () => void setSize(size),
    /** Changes what every filter holds. The single pages are read again when they are needed, so no old one comes back. */
    update: (next: (state: ActivityState) => ActivityState) => {
      for (const only of [null, ...ACTIVITY_SOURCES]) {
        void mutate<ActivityPage[]>(unstable_serialize(historyKey(orgId, only)), (pages) => next({ pages }).pages?.map((page) => ({
          ...page, items: only ? page.items.filter((item) => item.source === only) : page.items,
        })), { revalidate: false });
      }
      void mutate((key) => Array.isArray(key) && key[0] === HISTORY && key[1] === orgId, undefined, { revalidate: false });
    },
  };
}
