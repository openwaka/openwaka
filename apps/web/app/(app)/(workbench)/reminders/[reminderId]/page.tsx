"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { PageLoadError } from "@/components/page-header";
import { ReminderDetailView } from "@/components/reminder-detail-view";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { mapApiReminderToDemo } from "@/lib/api/reminder-view-model";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { useDemo } from "@/lib/state";

export default function ReminderDetailPage({ params }: { params: Promise<{ reminderId: string }> }) {
  const { reminderId } = React.use(params);
  const { unifiedGoals } = useWorkbenchOrg();
  const { dataSource, syncError, reloadWorkbench } = useDemo();
  const { t } = useLocale();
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
        <PageLoadError message={t("syncError", { error: t(errorCopyKey(syncError)) })} onRetry={reloadWorkbench} />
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
      <div className="mx-auto max-w-[560px] py-12 text-center">
        <h1 className="text-lg font-semibold text-foreground">{t("remindersNotFoundTitle")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("remindersNotFoundDesc")}</p>
        <Button className="mt-5" variant="outline" nativeButton={false} render={<Link href="/goals" />}>
          {t("goalsBack")}
        </Button>
      </div>
    );
  }
  if (resource.error) {
    return (
      <PageLoadError
        message={t("syncError", { error: t(errorCopyKey(loadErrorText(resource.error))) })}
        onRetry={() => void resource.reload()}
      />
    );
  }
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
