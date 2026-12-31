"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { Breadcrumb, PageLoadError } from "@/components/page-header";
import { ReminderDetailView } from "@/components/reminder-detail-view";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { mapApiReminderToDemo } from "@/lib/api/reminder-view-model";
import { useLocale } from "@/lib/i18n";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { useDemo } from "@/lib/state";

export default function ReminderDetailPage({ params }: { params: Promise<{ reminderId: string }> }) {
  const { reminderId } = React.use(params);
  const { unifiedGoals } = useWorkbenchOrg();
  const { dataSource, syncError, reloadWorkbench } = useDemo();
  if (unifiedGoals) {
    return (
      <React.Suspense fallback={<RedirectSkeleton />}>
        <UnifiedReminderRedirect reminderId={reminderId} />
      </React.Suspense>
    );
  }
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-3">
      {/* The detail view waits for the workbench's first load. When that load fails, offer its retry here. */}
      {dataSource !== "live" && syncError ? (
        <PageLoadError error={syncError} onRetry={reloadWorkbench} />
      ) : (
        <ReminderDetailView reminderId={reminderId} />
      )}
    </div>
  );
}

/**
 * Legacy `/reminders/{id}` links (including email/chat run links) redirect when unified-goals is on:
 * - recurring task -> `/goals?task={id}` (preserving `&run=`)
 * - one-time reminder -> `/reminders?task={id}` (preserving `&run=`)
 * - unauthorized / missing -> "Not found" without revealing existence (E6, E26).
 */
function UnifiedReminderRedirect({ reminderId }: { reminderId: string }) {
  const { orgId } = useWorkbenchOrg();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useLocale();
  const runId = searchParams.get("run");
  const resource = useOrgResource(orgId ? orgResources.reminder(orgId, reminderId, runId) : null);
  const body = resource.data?.reminder;
  const item = React.useMemo(
    () => (body ? mapApiReminderToDemo(body as Parameters<typeof mapApiReminderToDemo>[0]) : null),
    [body],
  );

  React.useEffect(() => {
    if (!item) return;
    const query = new URLSearchParams({ task: item.id, ...(runId ? { run: runId } : {}) }).toString();
    router.replace(item.schedule?.kind === "once" ? `/reminders?${query}` : `/goals?${query}`);
  }, [item, router, runId]);

  if (resource.error instanceof LoadError && resource.error.status === 404) {
    return (
      <div className="space-y-6">
        <Breadcrumb items={[{ href: "/goals", label: t("navGoals") }]} />
        <EmptyState
          title={t("remindersNotFoundTitle")}
          description={t("remindersNotFoundDesc")}
          action={<Link href="/goals" className={buttonVariants({ variant: "outline" })}>{t("goalsBack")}</Link>}
        />
      </div>
    );
  }
  if (resource.error) return <PageLoadError error={loadErrorText(resource.error)} onRetry={() => void resource.reload()} />;
  return <RedirectSkeleton />;
}

function RedirectSkeleton() {
  return (
    <div aria-busy="true" className="space-y-6">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-24 w-full rounded-xl" />
    </div>
  );
}
