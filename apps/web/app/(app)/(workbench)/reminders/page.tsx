"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { ReminderView } from "@/components/reminder-view";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";

export default function RemindersPage() {
  const { unifiedGoals } = useWorkbenchOrg();
  if (unifiedGoals) {
    return (
      <React.Suspense fallback={<RedirectSkeleton />}>
        <UnifiedRemindersRedirect />
      </React.Suspense>
    );
  }
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-3">
      <ReminderView />
    </div>
  );
}

/** Legacy `/reminders` links redirect to `/goals` when unified-goals is on, preserving `?task=` and `&run=` if present. */
function UnifiedRemindersRedirect() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const taskId = searchParams.get("task");
  const runId = searchParams.get("run");

  React.useEffect(() => {
    const next = new URLSearchParams();
    if (taskId) next.set("task", taskId);
    if (taskId && runId) next.set("run", runId);
    const query = next.toString();
    router.replace(query ? `/goals?${query}` : "/goals");
  }, [router, runId, taskId]);

  return <RedirectSkeleton />;
}

function RedirectSkeleton() {
  return (
    <div aria-busy="true" className="mx-auto max-w-[760px] space-y-4 py-8">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-24 w-full rounded-xl" />
    </div>
  );
}
